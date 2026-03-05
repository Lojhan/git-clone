import { mkdir, writeFile, symlink } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import type { Repository } from '../repository/repository.js';
import type { ObjectDatabase } from '../objects/database.js';
import type { Tree } from '../objects/types.js';

/**
 * Check out the contents of a tree OID into a target directory, analogous to
 * `git checkout <tree-ish>` (worktree write phase only — does not update HEAD).
 *
 * Existing files are overwritten; directories are created as needed.
 * `.git` entries in the tree are explicitly skipped for safety.
 *
 * @param treeOid   The OID of the root tree to materialise.
 * @param targetDir Absolute path to the directory to write into.
 * @param db        Object database to read from.
 */
export async function checkoutTree(
  treeOid: string,
  targetDir: string,
  db: ObjectDatabase,
): Promise<void> {
  const obj = await db.readObject(treeOid);
  if (obj.type !== 'tree') {
    throw new Error(`checkout: expected tree object, got ${obj.type}`);
  }
  await writeTreeToDir(obj, targetDir, db);
}

/**
 * Convenience wrapper: look up HEAD → tree → check out.
 *
 * @param repo       Repository to check out from.
 * @param targetDir  Directory to write into (defaults to repo.layout.workdir).
 */
export async function checkout(
  repo: Repository,
  targetDir?: string,
): Promise<string | null> {
  const commitOid = await repo.resolveHead();
  if (commitOid === null) return null;

  const commitObj = await repo.db.readObject(commitOid);
  if (commitObj.type !== 'commit') {
    throw new Error(`HEAD resolves to non-commit object: ${commitObj.type}`);
  }

  const outDir = targetDir ?? repo.layout.workdir;
  await checkoutTree(commitObj.tree, outDir, repo.db);
  return commitObj.tree;
}

async function writeTreeToDir(
  tree: Tree,
  dir: string,
  db: ObjectDatabase,
): Promise<void> {
  await mkdir(dir, { recursive: true });

  for (const entry of tree.entries) {
    if (entry.name === '.git') continue;  // safety: never write into a nested .git
    const dest = join(dir, entry.name);

    if (entry.mode === '040000') {
      // Sub-tree: recurse
      const subObj = await db.readObject(entry.oid);
      if (subObj.type !== 'tree') {
        throw new Error(`Expected tree for ${entry.name}, got ${subObj.type}`);
      }
      await writeTreeToDir(subObj, dest, db);

    } else if (entry.mode === '120000') {
      // Symbolic link: blob content is the link target
      const blobObj = await db.readObject(entry.oid);
      if (blobObj.type !== 'blob') throw new Error(`Expected blob for symlink ${entry.name}`);
      const target = blobObj.content.toString('utf8');
      try { await symlink(target, dest); } catch { /* already exists */ }

    } else {
      // Regular file or executable
      const blobObj = await db.readObject(entry.oid);
      if (blobObj.type !== 'blob') throw new Error(`Expected blob for ${entry.name}`);
      await mkdir(dirname(dest), { recursive: true });
      // mode 100755 → executable
      const execBit = entry.mode === '100755';
      await writeFile(dest, blobObj.content, { mode: execBit ? 0o755 : 0o644 });
    }
  }
}
