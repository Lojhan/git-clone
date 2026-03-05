import type { ObjectDatabase } from '../objects/database.js';
import type { Identity } from '../objects/types.js';
import { serializeCommit } from '../objects/commit.js';

export interface CommitTreeOptions {
  /** The tree OID to commit */
  tree: string;
  /** Parent commit OIDs (zero or more) */
  parents?: string[];
  /** Commit message */
  message: string;
  author: Identity;
  committer?: Identity;
  /** Optional GPG signature */
  gpgSig?: string;
}

/**
 * commit-tree: create a commit object pointing at the given tree.
 * Returns the new commit OID.
 */
export async function commitTree(
  opts: CommitTreeOptions,
  db: ObjectDatabase,
): Promise<string> {
  const committer = opts.committer ?? opts.author;
  const commit = {
    type: 'commit' as const,
    tree: opts.tree,
    parents: opts.parents ?? [],
    author: opts.author,
    committer,
    message: opts.message,
    ...(opts.gpgSig !== undefined ? { gpgSig: opts.gpgSig } : {}),
  };
  const content = serializeCommit(commit);
  return db.writeObject('commit', content);
}
