import { readFile, writeFile } from 'node:fs/promises';
import type { ParsedIndex, IndexEntry } from './entry.js';
import { parseIndex } from './parser.js';
import { writeIndex } from './writer.js';
import type { HashAlgorithm } from '../hash/index.js';

export * from './entry.js';
export { parseIndex } from './parser.js';
export { writeIndex } from './writer.js';

/**
 * High-level helper: read and parse the binary index file from disk.
 */
export async function readIndexFile(
  path: string,
  algo: HashAlgorithm = 'sha1',
): Promise<ParsedIndex> {
  const buf = await readFile(path);
  return parseIndex(buf, algo);
}

/**
 * High-level helper: serialize and write the index to disk.
 */
export async function writeIndexFile(path: string, index: ParsedIndex): Promise<void> {
  const buf = writeIndex(index);
  await writeFile(path, buf);
}

/**
 * Create an empty ParsedIndex with default version 2 and sha1.
 */
export function emptyIndex(algo: HashAlgorithm = 'sha1'): ParsedIndex {
  return { version: 2, algo, entries: [] };
}

/**
 * Stage a single file into the index.  If an entry with the same path and
 * stage already exists it is replaced; otherwise the new entry is appended.
 */
export function stageEntry(index: ParsedIndex, entry: IndexEntry): ParsedIndex {
  const filtered = index.entries.filter(
    e => !(e.path === entry.path && e.stage === entry.stage),
  );
  return { ...index, entries: [...filtered, entry] };
}

/**
 * Remove all entries for a given path from the index (all stages).
 */
export function removeEntry(index: ParsedIndex, path: string): ParsedIndex {
  return { ...index, entries: index.entries.filter(e => e.path !== path) };
}
