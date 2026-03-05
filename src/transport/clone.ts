/**
 * `git clone` — initialise, fetch, and check out a remote repository.
 *
 * Full workflow:
 *   1.  Discover refs (GET /info/refs?service=git-upload-pack).
 *   2.  Fetch a pack for all advertised refs ending in /HEAD, branches, tags.
 *   3.  Init a local repository.
 *   4.  Save the packfile + build the .idx alongside it.
 *   5.  Write all remote refs to local refs/remotes/<remote>/<branch>.
 *   6.  Track the HEAD ref as refs/heads/<defaultBranch>.
 *   7.  Checkout HEAD into the worktree.
 *   8.  Write a minimal remote config entry.
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { initRepository } from '../repository/init.js';
import { Repository } from '../repository/repository.js';
import { discoverRefs, fetchPack } from './http.js';
import type { DiscoveredRef, HttpTransportOptions } from './http.js';
import { parsePackfile } from '../pack/packfile.js';
import { buildPackIndex } from '../pack/packindex.js';
import { checkout } from '../plumbing/checkout.js';
import { add } from '../plumbing/add.js';
import { setConfigValue } from '../config/index.js';
import type { HashAlgorithm } from '../hash/index.js';

export interface CloneOptions {
  /** Remote alias name.  Defaults to "origin". */
  remote?: string;
  /** Branch to check out.  Defaults to the server's HEAD symbolic target. */
  branch?: string;
  /** Shallow clone depth.  Omit for a full clone. */
  depth?: number;
  algo?: HashAlgorithm;
  httpOptions?: HttpTransportOptions;
}

export interface CloneResult {
  repo: Repository;
  /** OID of the checked-out commit. */
  headOid: string;
  /** Number of objects received. */
  objectCount: number;
}

/**
 * Clone a remote repository into `targetDir`.
 *
 * @param url       Remote URL (http:// or https://).
 * @param targetDir Local directory to create (must not exist, or be empty).
 */
export async function clone(
  url:       string,
  targetDir: string,
  opts:      CloneOptions = {},
): Promise<CloneResult> {
  const remote = opts.remote ?? 'origin';
  const algo   = opts.algo   ?? 'sha1';

  // ── 1. Discover remote refs ─────────────────────────────────────────────
  const { refs } = await discoverRefs(url, opts.httpOptions);
  if (refs.length === 0) {
    throw new Error(`Remote at ${url} advertised no refs`);
  }

  // Find the default branch from HEAD symref, or fall back to main/master
  const defaultBranch = opts.branch ?? guessDefaultBranch(refs);

  // ── 2. Fetch pack ────────────────────────────────────────────────────────
  const wants = filterWants(refs);
  if (wants.length === 0) {
    throw new Error('No fetchable refs advertised by remote');
  }

  const fetchNeg = { wants, haves: [] as string[], done: true as const, ...(opts.depth !== undefined ? { depth: opts.depth } : {}) };
  const packData = await fetchPack(url, fetchNeg, opts.httpOptions);
  if (packData.length === 0) {
    throw new Error('Server sent an empty pack');
  }

  // ── 3. Init local repository ─────────────────────────────────────────────
  const { layout } = await initRepository({ path: targetDir, initialBranch: defaultBranch, algo });
  const repo = Repository.at(targetDir, false);

  // ── 4. Save pack + build .idx ────────────────────────────────────────────
  const packHash = createHash(algo === 'sha1' ? 'sha1' : 'sha256').update(packData).digest('hex');
  const packName = `pack-${packHash}`;
  const packDir  = layout.objectsPackDir;
  await mkdir(packDir, { recursive: true });
  await writeFile(join(packDir, `${packName}.pack`), packData);

  // Parse the pack to get per-object info for building the index
  const entries = await parsePackfile(packData, algo, async (oid) => {
    try {
      const raw = await repo.db.readRaw(oid);
      return { type: raw.type, data: raw.content };
    } catch { return null; }
  });

  const indexEntries = entries.map(e => ({ oid: e.oid, packOffset: e.packOffset, crc32: 0, type: e.type, data: e.data }));
  const idxBuf = buildPackIndex(indexEntries, packData, algo);
  await writeFile(join(packDir, `${packName}.idx`), idxBuf);

  // ── 5. Write remote refs ─────────────────────────────────────────────────
  for (const ref of refs) {
    if (!ref.refName || ref.refName === 'HEAD') continue;
    // e.g. refs/heads/main → refs/remotes/origin/main
    const localRef = mapToRemoteRef(ref.refName, remote);
    if (localRef) {
      await repo.refs.updateRef(localRef, ref.oid, `clone: ${url}`);
    }
  }

  // ── 6. Set up local tracking branch ──────────────────────────────────────
  const headRef = refs.find(r => r.refName === `refs/heads/${defaultBranch}`);
  const headOid = headRef?.oid ?? refs[0]?.oid ?? '';
  if (headOid) {
    await repo.refs.updateRef(`refs/heads/${defaultBranch}`, headOid, `clone: ${url}`);
    await repo.refs.setHeadSymbolic(`refs/heads/${defaultBranch}`);
  }

  // ── 7. Checkout + populate index ───────────────────────────────────────────
  await checkout(repo);
  // Stage all checked-out files so the index matches HEAD (clean status)
  const idx = await add([repo.layout.workdir], repo);
  await repo.saveIndex(idx);

  // ── 8. Write remote config entry ─────────────────────────────────────────
  const config = await repo.getConfig();
  setConfigValue(config, `remote.${remote}.url`, url);
  setConfigValue(config, `remote.${remote}.fetch`, `+refs/heads/*:refs/remotes/${remote}/*`);
  setConfigValue(config, `branch.${defaultBranch}.remote`, remote);
  setConfigValue(config, `branch.${defaultBranch}.merge`, `refs/heads/${defaultBranch}`);
  await repo.saveConfig(config);

  return { repo, headOid, objectCount: entries.length };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function guessDefaultBranch(refs: DiscoveredRef[]): string {
  // Use symref hint from HEAD if present
  const head = refs.find(r => r.refName === 'HEAD');
  if (head?.symref) {
    const branch = head.symref.replace(/^refs\/heads\//, '');
    return branch;
  }
  // Check for common branch names
  for (const name of ['main', 'master', 'trunk']) {
    if (refs.some(r => r.refName === `refs/heads/${name}`)) return name;
  }
  return 'main';
}

function filterWants(refs: DiscoveredRef[]): string[] {
  const oids = new Set<string>();
  for (const ref of refs) {
    // Skip peeled refs (^{}) — they'd cause duplicates.
    // Also skip any OIDs that aren't valid 40-char hex SHA-1s (e.g. stray
    // "version 1" banner lines that the parser may have mis-classified).
    if (!ref.refName.endsWith('^{}') && /^[0-9a-f]{40}$/.test(ref.oid)) {
      oids.add(ref.oid);
    }
  }
  return [...oids];
}

function mapToRemoteRef(refName: string, remote: string): string | null {
  if (refName.startsWith('refs/heads/')) {
    return `refs/remotes/${remote}/${refName.slice('refs/heads/'.length)}`;
  }
  if (refName.startsWith('refs/tags/')) {
    return refName;  // tags are local
  }
  return null;
}
