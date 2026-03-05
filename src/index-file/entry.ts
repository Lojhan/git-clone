import type { ObjectId, HashAlgorithm } from '../hash/index.js';

/** Conflict stage stored in the 2-bit stage field of the flags word. */
export type IndexStage = 0 | 1 | 2 | 3;

/**
 * A single entry in the Git binary index (DIRC format).
 *
 * The 40+ fields mirror the stat(2) cache kept for fast change-detection,
 * plus the blob OID and path for staging purposes.
 */
export interface IndexEntry {
  // stat(2) cache ─────────────────────────────────────────────────────────
  ctimeSec: number;
  ctimeNsec: number;
  mtimeSec: number;
  mtimeNsec: number;
  dev: number;
  ino: number;
  mode: number;
  uid: number;
  gid: number;
  size: number;

  // Object identity ────────────────────────────────────────────────────────
  /** SHA-1 (40 hex) or SHA-256 (64 hex) of the staged blob. */
  oid: ObjectId;

  // Flags word ─────────────────────────────────────────────────────────────
  assumeValid?: boolean;
  /** Stage 0 = normal; 1/2/3 = conflict stages (ancestor/ours/theirs). */
  stage: IndexStage;

  // Extended flags (version 3+) ────────────────────────────────────────────
  /** Skip-worktree: file is assumed up-to-date (sparse checkout). */
  skipWorktree?: boolean;
  /** Intent-to-add: file is staged with empty blob, not yet written. */
  intentToAdd?: boolean;

  /** Repository-root-relative path (UTF-8 NUL-terminated in the binary). */
  path: string;
}

/** Parsed representation of the Cache-Tree (TREE) extension. */
export interface CacheTreeEntry {
  path: string;
  /** Number of entries covered by this tree. -1 = invalidated. */
  entryCount: number;
  /** Number of subtrees below this node. */
  subtreeCount: number;
  /** Pre-computed tree OID; undefined when invalidated. */
  oid?: ObjectId;
}

/** REUC (Resolve Undo) entry – saves conflict data after a resolution. */
export interface ResolveUndoEntry {
  path: string;
  /** Modes for stages 1/2/3; 0 means absent. */
  modes: [number, number, number];
  /** OIDs for stages 1/2/3; '' means absent. */
  oids: [ObjectId, ObjectId, ObjectId];
}

/** Top-level parsed index. */
export interface ParsedIndex {
  version: 2 | 3 | 4;
  algo: HashAlgorithm;
  entries: IndexEntry[];
  cacheTree?: CacheTreeEntry[] | undefined;
  resolveUndo?: ResolveUndoEntry[] | undefined;
}

/** Mode constants for index entries. */
export const INDEX_MODE_REGULAR_FILE   = 0o100644;
export const INDEX_MODE_EXECUTABLE     = 0o100755;
export const INDEX_MODE_SYMLINK        = 0o120000;
export const INDEX_MODE_GITLINK        = 0o160000;
