/**
 * `git fetch` — download new objects and refs from a remote.
 *
 * Workflow:
 *   1. Discover remote refs.
 *   2. Determine which OIDs we already have (haves).
 *   3. Request missing OIDs (wants).
 *   4. Save the received pack + build its index.
 *   5. Update remote-tracking refs.
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Repository } from '../repository/repository.js';
import { discoverRefs, fetchPack } from './http.js';
import type { HttpTransportOptions } from './http.js';
import { parsePackfile } from '../pack/packfile.js';
import { buildPackIndex } from '../pack/packindex.js';
import { getRemote } from '../config/index.js';
import type { HashAlgorithm } from '../hash/index.js';

export interface FetchOptions {
  /** Remote alias name (default: "origin"). */
  remote?: string;
  /** Extra HTTP headers. */
  httpOptions?: HttpTransportOptions;
  /** Shallow depth. */
  depth?: number;
  algo?: HashAlgorithm;
  /** If true, also update the local branch tracking the remote. */
  updateTracking?: boolean;
}

export interface FetchResult {
  /** Number of new objects received. */
  objectCount: number;
  /** Refs that changed locally. */
  updatedRefs: Array<{ localRef: string; oldOid: string | null; newOid: string }>;
}

export async function fetch(
  repo: Repository,
  opts: FetchOptions = {},
): Promise<FetchResult> {
  const remoteName = opts.remote ?? 'origin';
  const algo       = opts.algo   ?? repo.db.algo;

  // Resolve the remote URL from config
  const config = await repo.getConfig();
  const remote = getRemote(config, remoteName);
  if (!remote) throw new Error(`Remote '${remoteName}' not configured`);
  const url = remote.url;

  const { refs } = await discoverRefs(url, opts.httpOptions);
  if (refs.length === 0) return { objectCount: 0, updatedRefs: [] };

  const wants: string[] = [];
  for (const ref of refs) {
    if (ref.refName.endsWith('^{}')) continue;
    if (!(await repo.db.hasObject(ref.oid))) {
      wants.push(ref.oid);
    }
  }

  const uniqueWants = [...new Set(wants)];
  let objectCount = 0;

  if (uniqueWants.length > 0) {
    const haves: string[] = [];
    const localRefs = await repo.refs.listRefs('refs');
    for (const oid of localRefs.values()) {
      haves.push(oid);
    }

    const fetchNeg = {
      wants: uniqueWants,
      haves,
      done: true as const,
      ...(opts.depth !== undefined ? { depth: opts.depth } : {}),
    };
    const packData = await fetchPack(url, fetchNeg, opts.httpOptions);

    if (packData.length > 0) {
      const packHash = createHash(algo === 'sha1' ? 'sha1' : 'sha256')
        .update(packData).digest('hex');
      const packName = `pack-${packHash}`;
      const packDir  = repo.layout.objectsPackDir;
      await mkdir(packDir, { recursive: true });
      await writeFile(join(packDir, `${packName}.pack`), packData);

      const entries = await parsePackfile(packData, algo, async (oid) => {
        try {
          const raw = await repo.db.readRaw(oid);
          return { type: raw.type, data: raw.content };
        } catch { return null; }
      });

      const indexEntries = entries.map(e => ({
        oid: e.oid, packOffset: e.packOffset, crc32: 0, type: e.type, data: e.data,
      }));
      const idxBuf = buildPackIndex(indexEntries, packData, algo);
      await writeFile(join(packDir, `${packName}.idx`), idxBuf);

      objectCount = entries.length;
    }
  }

  const updatedRefs: FetchResult['updatedRefs'] = [];
  for (const ref of refs) {
    if (ref.refName === 'HEAD' || ref.refName.endsWith('^{}')) continue;
    const localRef = remoteTrackingRef(ref.refName, remoteName);
    if (!localRef) continue;
    const oldOid = await repo.refs.resolve(localRef);
    if (oldOid === ref.oid) continue;
    await repo.refs.updateRef(localRef, ref.oid, `fetch: ${url}`);
    updatedRefs.push({ localRef, oldOid, newOid: ref.oid });
  }

  return { objectCount, updatedRefs };
}

function remoteTrackingRef(refName: string, remote: string): string | null {
  if (refName.startsWith('refs/heads/')) {
    return `refs/remotes/${remote}/${refName.slice('refs/heads/'.length)}`;
  }
  if (refName.startsWith('refs/tags/')) return refName;
  return null;
}
