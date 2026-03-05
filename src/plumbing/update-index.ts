import { stat } from 'node:fs/promises';
import type { ParsedIndex, IndexEntry } from '../index-file/entry.js';
import {
  INDEX_MODE_REGULAR_FILE,
  INDEX_MODE_EXECUTABLE,
  INDEX_MODE_SYMLINK,
  INDEX_MODE_GITLINK,
} from '../index-file/entry.js';
import { stageEntry, removeEntry } from '../index-file/index.js';
import type { HashAlgorithm } from '../hash/index.js';
import type { ObjectDatabase } from '../objects/database.js';

export interface UpdateIndexAdd {
  op: 'add';
  path: string;
  /** Absolute filesystem path to read stat from; defaults to path */
  fsPath?: string;
  oid: string;
  mode?: number;
}

export interface UpdateIndexRemove {
  op: 'remove';
  path: string;
}

export interface UpdateIndexCacheInfo {
  op: 'cacheinfo';
  mode: number;
  oid: string;
  path: string;
}

export type UpdateIndexOp = UpdateIndexAdd | UpdateIndexRemove | UpdateIndexCacheInfo;

/**
 * update-index: modify the Git staging area (index).
 *
 * Applies a sequence of operations to a ParsedIndex, returning the updated copy.
 * The caller is responsible for persisting the result with writeIndexFile.
 */
export async function updateIndex(
  index: ParsedIndex,
  ops: readonly UpdateIndexOp[],
): Promise<ParsedIndex> {
  let current = index;

  for (const op of ops) {
    if (op.op === 'remove') {
      current = removeEntry(current, op.path);
      continue;
    }

    if (op.op === 'cacheinfo') {
      const entry: IndexEntry = {
        ctimeSec: 0, ctimeNsec: 0,
        mtimeSec: 0, mtimeNsec: 0,
        dev: 0, ino: 0,
        mode: op.mode,
        uid: 0, gid: 0,
        size: 0,
        oid: op.oid,
        path: op.path,
        stage: 0,
      };
      current = stageEntry(current, entry);
      continue;
    }

    // op === 'add': stat the file for real metadata
    const fsPath = op.fsPath ?? op.path;
    const st = await stat(fsPath);
    const mode = op.mode ?? (st.mode & 0o111 ? INDEX_MODE_EXECUTABLE : INDEX_MODE_REGULAR_FILE);
    const entry: IndexEntry = {
      ctimeSec: Math.floor(st.ctimeMs / 1000),
      ctimeNsec: (st.ctimeMs % 1000) * 1_000_000,
      mtimeSec: Math.floor(st.mtimeMs / 1000),
      mtimeNsec: (st.mtimeMs % 1000) * 1_000_000,
      dev: st.dev,
      ino: st.ino,
      mode,
      uid: st.uid,
      gid: st.gid,
      size: st.size,
      oid: op.oid,
      path: op.path,
      stage: 0,
    };
    current = stageEntry(current, entry);
  }

  return current;
}
