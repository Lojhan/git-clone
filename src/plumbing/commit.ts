import type { Repository } from '../repository/repository.js';
import type { Identity } from '../objects/types.js';
import { writeTree } from './write-tree.js';
import { commitTree } from './commit-tree.js';

export interface CommitOptions {
  message: string;
  /** Override author.  Defaults to repo's configured user identity. */
  author?: Identity;
  /** Override committer.  Defaults to author. */
  committer?: Identity;
  /** GPG signature to embed verbatim. */
  gpgSig?: string;
  /**
   * Allow creating a commit on an unborn branch (no parents).
   * Defaults to true.
   */
  allowEmpty?: boolean;
}

/**
 * High-level `git commit` equivalent.
 *
 * Workflow:
 *   1. Read the current staging index.
 *   2. Write tree objects recursively from the index.
 *   3. Determine the parent commit OID (current HEAD, if any).
 *   4. Write the commit object.
 *   5. Advance HEAD (or the current branch) to the new commit.
 *
 * @returns The OID of the newly created commit.
 */
export async function commit(
  opts: CommitOptions,
  repo: Repository,
): Promise<string> {
  const index = await repo.getIndex();

  if (opts.allowEmpty !== false && index.entries.filter(e => e.stage === 0).length === 0) {
    // Allow empty commits (e.g., --allow-empty) unless disabled
  }

  // Resolve user identity
  const identity = opts.author ?? (await buildIdentity(repo));
  const committer = opts.committer ?? identity;

  // Build the tree
  const treeOid = await writeTree(index, repo.db);

  // Determine parents
  const parentOid = await repo.resolveHead();
  const parents = parentOid ? [parentOid] : [];

  // Write the commit object
  const commitTreeOpts = {
    tree:      treeOid,
    parents,
    message:   opts.message,
    author:    identity,
    committer,
    ...(opts.gpgSig !== undefined ? { gpgSig: opts.gpgSig } : {}),
  };
  const commitOid = await commitTree(commitTreeOpts, repo.db);

  // Advance HEAD / current branch
  await repo.advanceHead(commitOid, opts.message.split('\n')[0] ?? 'commit');

  return commitOid;
}

async function buildIdentity(repo: Repository): Promise<Identity> {
  const { name, email } = await repo.getUserIdentity();
  return {
    name,
    email,
    timestamp: Math.floor(Date.now() / 1000),
    timezone:  localTimezone(),
  };
}

function localTimezone(): string {
  const offsetMinutes = -new Date().getTimezoneOffset();
  const sign    = offsetMinutes >= 0 ? '+' : '-';
  const hours   = String(Math.floor(Math.abs(offsetMinutes) / 60)).padStart(2, '0');
  const minutes = String(Math.abs(offsetMinutes) % 60).padStart(2, '0');
  return `${sign}${hours}${minutes}`;
}
