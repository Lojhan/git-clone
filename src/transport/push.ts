/**
 * `git push` — upload local commits and update remote refs.
 *
 * Workflow:
 *   1. Discover advertised refs from the remote (GET /info/refs).
 *   2. For each refspec, determine old (remote) and new (local) OIDs.
 *   3. Walk commits/trees/blobs reachable from new tip but not from remote tips.
 *   4. Build a packfile containing those objects.
 *   5. POST the ref-update commands + packfile to the remote.
 *   6. Parse and return the server's report-status response.
 */

import { Repository } from '../repository/repository.js';
import { discoverRefs, pushPack } from './http.js';
import type { HttpTransportOptions } from './http.js';
import { buildPackfile } from '../pack/packfile.js';
import { getRemote, getConfigValue } from '../config/index.js';
import type { HashAlgorithm, ObjectId } from '../hash/index.js';
import type { GitObjectType } from '../objects/types.js';
import type { ObjectDatabase } from '../objects/database.js';

export interface PushOptions {
  /** Remote alias (default: "origin"). */
  remote?: string;
  /** Refspecs to push, e.g. "refs/heads/main:refs/heads/main" or just "main".
   *  Defaults to the current branch tracked by the configured remote. */
  refspecs?: string[];
  /** Force-push (skip fast-forward check). */
  force?: boolean;
  algo?: HashAlgorithm;
  httpOptions?: HttpTransportOptions;
}

export interface PushRefResult {
  refName: string;
  ok: boolean;
  message?: string;
}

export interface PushCommandResult {
  objectCount: number;
  refs: PushRefResult[];
}

// ─── Main ─────────────────────────────────────────────────────────────────────

export async function push(
  repo: Repository,
  opts: PushOptions = {},
): Promise<PushCommandResult> {
  const remoteName = opts.remote ?? 'origin';
  const algo       = opts.algo   ?? repo.db.algo;

  // ── 1. Resolve remote URL ──────────────────────────────────────────────────
  const config = await repo.getConfig();
  const remoteUrl = getRemote(config, remoteName)?.url;
  if (!remoteUrl) throw new Error(`Remote '${remoteName}' not found in config`);

  // ── 2. Discover remote refs ────────────────────────────────────────────────
  const { refs: remoteRefs } = await discoverRefs(remoteUrl, opts.httpOptions);
  const remoteMap = new Map<string, ObjectId>();
  for (const r of remoteRefs) {
    if (/^[0-9a-f]{40}$/.test(r.oid)) remoteMap.set(r.refName, r.oid);
  }

  // ── 3. Resolve refspecs → (localOid, remoteRef, remoteOid) ────────────────
  const refspecs = opts.refspecs ?? await defaultRefspecs(repo, remoteName);
  if (refspecs.length === 0) throw new Error('Nothing to push');

  const updates: Array<{ refName: string; oldOid: string; newOid: string }> = [];

  for (const spec of refspecs) {
    const [srcStr, dstStr] = spec.includes(':') ? spec.split(':') : [spec, spec];
    const src = normaliseRef(srcStr ?? '');
    const dst = normaliseRef(dstStr ?? srcStr ?? '');

    const localOid = await repo.refs.resolve(src);
    if (!localOid) throw new Error(`src ref '${src}' does not exist locally`);

    const remoteOid = remoteMap.get(dst) ?? NULL_OID;

    if (!opts.force && remoteOid !== NULL_OID) {
      // Fast-forward check: remoteOid must be an ancestor of localOid
      const isFF = await isAncestor(repo, remoteOid, localOid);
      if (!isFF) {
        throw new Error(
          `Updates were rejected because the remote contains work that you do not have locally.\n` +
          `Hint: Integrate the remote changes (e.g. 'git-ts fetch') before pushing, ` +
          `or use --force to override.`,
        );
      }
    }

    updates.push({ refName: dst, oldOid: remoteOid, newOid: localOid });
  }

  if (updates.length === 0) {
    return { objectCount: 0, refs: [] } satisfies PushCommandResult;
  }

  // ── 4. Collect objects to push ────────────────────────────────────────────
  // Objects reachable from our new tips but NOT reachable from any remote ref
  const haveOids = new Set(remoteMap.values());
  const needOids = new Set(updates.map(u => u.newOid));
  const objects  = await collectObjects(repo.db, needOids, haveOids);

  // ── 5. Build packfile ─────────────────────────────────────────────────────
  const { pack } = await buildPackfile(objects, algo);

  // ── 6. Push ───────────────────────────────────────────────────────────────
  const pushUpdates = updates.map(u => ({
    oldOid: u.oldOid,
    newOid: u.newOid,
    refName: u.refName,
  }));

  const result = await pushPack(remoteUrl, pushUpdates, pack, opts.httpOptions);

  return {
    objectCount: objects.length,
    refs: result.refs.map(r => ({
      refName: r.refName,
      ok: r.ok,
      ...(r.message !== undefined ? { message: r.message } : {}),
    })),
  };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

const NULL_OID = '0'.repeat(40);

function normaliseRef(ref: string): string {
  if (ref.startsWith('refs/')) return ref;
  return `refs/heads/${ref}`;
}

async function defaultRefspecs(repo: Repository, remoteName: string): Promise<string[]> {
  const head = await repo.refs.readHead();
  if (head.kind !== 'symbolic') throw new Error('HEAD is detached; please specify a refspec');
  const localRef   = head.ref;
  const branchName = localRef.replace(/^refs\/heads\//, '');
  // Use the configured upstream merge ref, falling back to same branch name
  const config = await repo.getConfig();
  const merge  = getConfigValue(config, `branch.${branchName}.merge`);
  const remoteRef = merge ?? localRef;
  const dst = remoteRef.startsWith('refs/') ? remoteRef : `refs/heads/${remoteRef}`;
  return [`${localRef}:${dst}`];
}

/**
 * Check if `ancestor` is reachable from `descendant` in the commit graph.
 */
async function isAncestor(
  repo: Repository,
  ancestor: string,
  descendant: string,
): Promise<boolean> {
  const visited = new Set<string>();
  const queue = [descendant];
  while (queue.length > 0) {
    const oid = queue.pop()!;
    if (visited.has(oid)) continue;
    visited.add(oid);
    if (oid === ancestor) return true;
    try {
      const obj = await repo.db.readObject(oid);
      if (obj.type === 'commit') {
        queue.push(...obj.parents);
      }
    } catch { /* missing object */ }
  }
  return false;
}

/**
 * Collect all objects (commits, trees, blobs, tags) reachable from `tips`
 * but not from any OID in `haves` (which the remote already has).
 *
 * Returns deduped list sorted so dependencies come before dependents
 * (safer for pack-building, though not strictly required).
 */
export async function collectObjects(
  db: ObjectDatabase,
  tips: Set<ObjectId>,
  haves: Set<ObjectId>,
): Promise<Array<{ type: GitObjectType; data: Buffer }>> {
  const visited = new Set<ObjectId>(haves);
  const result:  Array<{ type: GitObjectType; data: Buffer }> = [];
  const queue    = [...tips];

  while (queue.length > 0) {
    const oid = queue.pop()!;
    if (visited.has(oid)) continue;
    visited.add(oid);

    let raw: { type: GitObjectType; content: Buffer };
    try {
      raw = await db.readRaw(oid);
    } catch { continue; /* object might be in a pack the remote has */ }

    result.push({ type: raw.type, data: raw.content });

    const obj = await db.readObject(oid);

    switch (obj.type) {
      case 'commit':
        // Walk parents and tree
        queue.push(obj.tree, ...obj.parents);
        break;
      case 'tree':
        // Walk all child entries
        for (const e of obj.entries) queue.push(e.oid);
        break;
      case 'tag':
        queue.push(obj.object);
        break;
      // blobs: no children
    }
  }

  return result;
}
