import type { ObjectId, HashAlgorithm } from '../hash/index.js';

export type { ObjectId, HashAlgorithm };

/** The four canonical Git object types stored in the object database. */
export type GitObjectType = 'blob' | 'tree' | 'commit' | 'tag';

/** All types including packfile-only delta types (for pack parsing). */
export type PackObjectType =
  | GitObjectType
  | 'ofs_delta'
  | 'ref_delta';

/** Numeric type codes as used in packfile object headers. */
export const PACK_TYPE_CODE: Record<string, number> = {
  commit: 1,
  tree: 2,
  blob: 3,
  tag: 4,
  ofs_delta: 6,
  ref_delta: 7,
};

export const PACK_CODE_TYPE: Record<number, PackObjectType> = {
  1: 'commit',
  2: 'tree',
  3: 'blob',
  4: 'tag',
  6: 'ofs_delta',
  7: 'ref_delta',
};

/** A fully-deserialized blob. */
export interface Blob {
  readonly type: 'blob';
  readonly content: Buffer;
}

/** A single entry within a tree object. */
export interface TreeEntry {
  /** Octal mode string, e.g. "100644", "040000", "120000". */
  mode: string;
  name: string;
  /** Hex-encoded OID (20 bytes → 40 hex chars, or 32 bytes → 64 hex chars). */
  oid: ObjectId;
}

/** A fully-deserialized tree. */
export interface Tree {
  readonly type: 'tree';
  readonly entries: TreeEntry[];
}

/** Author/committer identity as stored in commit and tag objects. */
export interface Identity {
  name: string;
  email: string;
  /** Unix timestamp in seconds. */
  timestamp: number;
  /** Timezone offset string, e.g. "+0200" or "-0500". */
  timezone: string;
}

/** A fully-deserialized commit. */
export interface Commit {
  readonly type: 'commit';
  readonly tree: ObjectId;
  readonly parents: ObjectId[];
  readonly author: Identity;
  readonly committer: Identity;
  /** Optional embedded GPG/SSH signature. */
  readonly gpgSig?: string;
  readonly message: string;
}

/** A fully-deserialized annotated tag. */
export interface AnnotatedTag {
  readonly type: 'tag';
  readonly object: ObjectId;
  readonly objectType: GitObjectType;
  readonly tag: string;
  readonly tagger: Identity;
  /** Optional embedded GPG signature. */
  readonly gpgSig?: string;
  readonly message: string;
}

/** Union of all Git objects. */
export type GitObject = Blob | Tree | Commit | AnnotatedTag;

/** Valid tree entry modes. */
export const VALID_MODES = new Set([
  '100644', // regular file
  '100755', // executable file
  '120000', // symbolic link
  '040000', // directory / subtree
  '160000', // gitlink (submodule)
]);
