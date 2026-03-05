import type { Tree, TreeEntry } from './types.js';
import { VALID_MODES } from './types.js';
import { hexToBuffer, HASH_BYTE_LEN } from '../hash/index.js';
import type { HashAlgorithm } from '../hash/index.js';

/**
 * Sort key for tree entries according to Git spec:
 *
 *   "Entries are sorted in lexicographic order of their name,
 *    treating directory entries as if they had a trailing '/'"
 *
 * Concretely: directory entries (mode "040000") sort with a virtual
 * trailing slash so `foo/` comes after `foo-bar` but before `fooZ`.
 */
function treeEntryKey(entry: TreeEntry): string {
  return entry.mode === '040000' ? `${entry.name}/` : entry.name;
}

/**
 * Compare two tree entries using Git's canonical unsigned-byte ordering.
 */
export function compareTreeEntries(a: TreeEntry, b: TreeEntry): number {
  const ka = treeEntryKey(a);
  const kb = treeEntryKey(b);
  for (let i = 0; i < Math.min(ka.length, kb.length); i++) {
    const diff = (ka.charCodeAt(i) & 0xff) - (kb.charCodeAt(i) & 0xff);
    if (diff !== 0) return diff;
  }
  return ka.length - kb.length;
}

/**
 * Serialize a list of tree entries into the raw binary payload of a tree object.
 *
 * Format per entry:
 *   <mode-ascii> SP <filename-utf8> NUL <hash-raw-20-or-32-bytes>
 *
 * Entries are sorted according to treeEntryKey before serialization.
 */
export function serializeTree(entries: TreeEntry[], algo: HashAlgorithm = 'sha1'): Buffer {
  const sorted = [...entries].sort(compareTreeEntries);
  const hashLen = HASH_BYTE_LEN[algo];

  const parts: Buffer[] = [];
  for (const entry of sorted) {
    if (!VALID_MODES.has(entry.mode)) {
      throw new Error(`Invalid tree entry mode: ${entry.mode}`);
    }
    // mode SP filename NUL
    const prefix = Buffer.from(`${entry.mode} ${entry.name}\0`, 'utf8');
    const hash = hexToBuffer(entry.oid);
    if (hash.length !== hashLen) {
      throw new Error(
        `OID ${entry.oid} has ${hash.length} bytes, expected ${hashLen} for ${algo}`,
      );
    }
    parts.push(prefix, hash);
  }
  return Buffer.concat(parts);
}

/**
 * Deserialize the raw binary payload of a tree object into a list of TreeEntries.
 */
export function deserializeTree(raw: Buffer, algo: HashAlgorithm = 'sha1'): Tree {
  const hashLen = HASH_BYTE_LEN[algo];
  const entries: TreeEntry[] = [];
  let i = 0;

  while (i < raw.length) {
    // Find the space separating mode from filename
    const spaceIdx = raw.indexOf(0x20, i); // 0x20 = ' '
    if (spaceIdx === -1) break;
    const mode = raw.subarray(i, spaceIdx).toString('ascii');

    // Find the NUL terminating the filename
    const nulIdx = raw.indexOf(0x00, spaceIdx + 1);
    if (nulIdx === -1) break;
    const name = raw.subarray(spaceIdx + 1, nulIdx).toString('utf8');

    // Read the raw hash bytes
    const hashStart = nulIdx + 1;
    const hashEnd = hashStart + hashLen;
    const oid = raw.subarray(hashStart, hashEnd).toString('hex');

    entries.push({ mode, name, oid });
    i = hashEnd;
  }

  return { type: 'tree', entries };
}
