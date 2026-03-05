/**
 * `git branch` — create, list, rename, and delete branches.
 */

import type { Repository } from '../repository/repository.js';
import type { ObjectId } from '../hash/index.js';

export interface BranchInfo {
  name: string;
  oid: ObjectId;
  isCurrent: boolean;
}

/**
 * List all local branches.
 */
export async function listBranches(repo: Repository): Promise<BranchInfo[]> {
  const refs = await repo.refs.listRefs('refs/heads');
  const head = await repo.refs.readHead();
  const currentRef = head.kind === 'symbolic' ? head.ref : null;

  const branches: BranchInfo[] = [];
  for (const [ref, oid] of refs) {
    const name = ref.replace(/^refs\/heads\//, '');
    branches.push({
      name,
      oid,
      isCurrent: ref === currentRef,
    });
  }
  return branches.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Create a new branch at `startPoint` (default: HEAD).
 */
export async function createBranch(
  repo: Repository,
  name: string,
  startPoint?: ObjectId,
): Promise<void> {
  const oid = startPoint ?? await repo.refs.resolveHead();
  if (!oid) throw new Error('Cannot create branch: no commits in repository');
  const refPath = `refs/heads/${name}`;
  const existing = await repo.refs.resolve(refPath);
  if (existing) throw new Error(`Branch '${name}' already exists`);
  await repo.refs.updateRef(refPath, oid, `branch: Created from ${oid.slice(0, 7)}`);
}

/**
 * Delete a branch.  Refuses to delete the current branch.
 */
export async function deleteBranch(repo: Repository, name: string): Promise<void> {
  const head = await repo.refs.readHead();
  if (head.kind === 'symbolic' && head.ref === `refs/heads/${name}`) {
    throw new Error(`Cannot delete branch '${name}': it is your current branch`);
  }
  const refPath = `refs/heads/${name}`;
  const existing = await repo.refs.resolve(refPath);
  if (!existing) throw new Error(`Branch '${name}' not found`);
  await repo.refs.deleteRef(refPath);
}

/**
 * Rename a branch.
 */
export async function renameBranch(
  repo: Repository,
  oldName: string,
  newName: string,
): Promise<void> {
  const oldRef = `refs/heads/${oldName}`;
  const newRef = `refs/heads/${newName}`;
  const oid = await repo.refs.resolve(oldRef);
  if (!oid) throw new Error(`Branch '${oldName}' not found`);
  const exists = await repo.refs.resolve(newRef);
  if (exists) throw new Error(`Branch '${newName}' already exists`);
  await repo.refs.updateRef(newRef, oid, `branch: renamed ${oldName} to ${newName}`);
  await repo.refs.deleteRef(oldRef);

  // If it was the current branch, update HEAD
  const head = await repo.refs.readHead();
  if (head.kind === 'symbolic' && head.ref === oldRef) {
    await repo.refs.setHeadSymbolic(newRef);
  }
}

export function formatBranches(branches: BranchInfo[]): string {
  return branches
    .map(b => `${b.isCurrent ? '* ' : '  '}${b.name}`)
    .join('\n');
}
