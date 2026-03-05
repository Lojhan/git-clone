import type { ParsedIndex, IndexEntry } from '../index-file/entry.js';
import type { ObjectDatabase } from '../objects/database.js';
import { serializeTree } from '../objects/tree.js';
import type { TreeEntry } from '../objects/types.js';

/**
 * write-tree: build tree objects from the current index and return the root tree OID.
 *
 * The index is expected to be fully merged (no conflict stages).
 * Sub-trees are created recursively from directory prefixes.
 */
export async function writeTree(
  index: ParsedIndex,
  db: ObjectDatabase,
): Promise<string> {
  // Group entries by directory prefix. We build the tree bottom-up.
  // Each entry's path is relative to the worktree root.
  return buildTree(
    index.entries.filter(e => e.stage === 0),
    '',
    db,
  );
}

async function buildTree(
  entries: readonly IndexEntry[],
  prefix: string,
  db: ObjectDatabase,
): Promise<string> {
  // Collect direct children of `prefix` (files) and unique sub-directory names
  const directFiles: IndexEntry[] = [];
  const subDirNames = new Set<string>();

  for (const entry of entries) {
    const rel = prefix === '' ? entry.path : entry.path.startsWith(prefix + '/')
      ? entry.path.slice(prefix.length + 1)
      : null;

    if (rel === null) continue;

    const slashIdx = rel.indexOf('/');
    if (slashIdx === -1) {
      directFiles.push(entry);
    } else {
      subDirNames.add(rel.slice(0, slashIdx));
    }
  }

  const treeEntries: TreeEntry[] = [];

  // Recurse into subdirectories
  for (const dirName of subDirNames) {
    const dirPrefix = prefix === '' ? dirName : `${prefix}/${dirName}`;
    const subEntries = entries.filter(e => e.path.startsWith(dirPrefix + '/'));
    const subOid = await buildTree(subEntries, dirPrefix, db);
    treeEntries.push({
      mode: '040000',
      name: dirName,
      oid: subOid,
    });
  }

  // Add direct file entries
  for (const entry of directFiles) {
    const name = prefix === '' ? entry.path : entry.path.slice(prefix.length + 1);
    treeEntries.push({
      mode: entry.mode.toString(8).padStart(6, '0'),
      name,
      oid: entry.oid,
    });
  }

  const treeContent = serializeTree(treeEntries, db.algo);
  return db.writeObject('tree', treeContent);
}
