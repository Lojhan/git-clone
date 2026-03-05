import { readFile, stat, readdir } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import type { Repository } from '../repository/repository.js';
import { stageEntry } from '../index-file/index.js';
import type { ParsedIndex, IndexEntry } from '../index-file/entry.js';
import { INDEX_MODE_REGULAR_FILE, INDEX_MODE_EXECUTABLE, INDEX_MODE_SYMLINK } from '../index-file/entry.js';

/**
 * Stage one or more file paths into the repository index, analogous to
 * `git add <path>…`.
 *
 * For each path:
 *   1. stat(2) the file for metadata.
 *   2. Read the file contents.
 *   3. Write a blob object to the object database.
 *   4. Update the index entry with the real stat data and computed OID.
 *
 * Directories are expanded recursively.
 * Paths must be absolute or relative to `workdir`.
 *
 * @returns Updated index (caller must call `repo.saveIndex(idx)` to persist).
 */
export async function add(
  paths: string[],
  repo: Repository,
): Promise<ParsedIndex> {
  const workdir = repo.layout.workdir;
  let index = await repo.getIndex();

  for (const p of paths) {
    const abs = resolve(workdir, p);
    const st = await stat(abs);

    if (st.isDirectory()) {
      // Recurse — collect all files under this directory
      const expanded = await expandDirectory(abs);
      for (const file of expanded) {
        index = await stageFile(file, workdir, repo, index);
      }
    } else {
      index = await stageFile(abs, workdir, repo, index);
    }
  }

  return index;
}

/**
 * Stage a single regular file.
 */
async function stageFile(
  abs: string,
  workdir: string,
  repo: Repository,
  index: ParsedIndex,
): Promise<ParsedIndex> {
  const st     = await stat(abs);
  const relPath = relative(workdir, abs).replace(/\\/g, '/'); // normalise on Windows

  const content = await readFile(abs);
  const oid     = await repo.db.writeObject('blob', content);

  let mode: number;
  if (st.isSymbolicLink()) {
    mode = INDEX_MODE_SYMLINK;
  } else if (st.mode & 0o111) {
    mode = INDEX_MODE_EXECUTABLE;
  } else {
    mode = INDEX_MODE_REGULAR_FILE;
  }

  const entry: IndexEntry = {
    ctimeSec:  Math.floor(st.ctimeMs / 1000),
    ctimeNsec: (st.ctimeMs % 1000) * 1_000_000,
    mtimeSec:  Math.floor(st.mtimeMs / 1000),
    mtimeNsec: (st.mtimeMs % 1000) * 1_000_000,
    dev:   st.dev,
    ino:   st.ino,
    mode,
    uid:   st.uid,
    gid:   st.gid,
    size:  st.size,
    oid,
    path:  relPath,
    stage: 0,
  };

  return stageEntry(index, entry);
}

/**
 * Recursively collect all regular files under a directory.
 */
async function expandDirectory(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const e of entries) {
    if (e.name === '.git') continue;  // never stage .git itself
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      files.push(...await expandDirectory(full));
    } else {
      files.push(full);
    }
  }
  return files;
}
