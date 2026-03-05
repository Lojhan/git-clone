import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  serializeTree,
  deserializeTree,
  compareTreeEntries,
} from '../../src/objects/tree.js';
import type { TreeEntry } from '../../src/objects/types.js';
import { hashObject } from '../../src/hash/index.js';

// A dummy SHA-1 hash to use in tests
const DUMMY_OID = '0'.repeat(40);
const DUMMY_OID_2 = '1'.repeat(40);

describe('compareTreeEntries', () => {
  it('sorts regular files lexicographically', () => {
    const a: TreeEntry = { mode: '100644', name: 'alpha', oid: DUMMY_OID };
    const b: TreeEntry = { mode: '100644', name: 'beta', oid: DUMMY_OID };
    assert(compareTreeEntries(a, b) < 0);
    assert(compareTreeEntries(b, a) > 0);
  });

  it('treats directory entries as having a trailing slash', () => {
    // "foo" (file) vs "foo-" (file) vs "foo/" (dir "foo")
    // Git sorts: foo-bar < foo < foo/z
    // With the trailing-slash rule: "foo/" > "foo" but only when 'f','o','o' match
    // "foo" plain < "foo/" because "foo\0" < "foo/"  (NUL=0x00 < '/'=0x2F)
    const file: TreeEntry = { mode: '100644', name: 'foo', oid: DUMMY_OID };
    const dir: TreeEntry = { mode: '040000', name: 'foo', oid: DUMMY_OID };
    // file key = "foo", dir key = "foo/" → file < dir
    assert(compareTreeEntries(file, dir) < 0);
  });

  it('places "foo-" before directory "foo"', () => {
    // "foo-" < "foo/" because '-' (0x2D) < '/' (0x2F)
    const fileDash: TreeEntry = { mode: '100644', name: 'foo-', oid: DUMMY_OID };
    const dir:      TreeEntry = { mode: '040000', name: 'foo',  oid: DUMMY_OID };
    assert(compareTreeEntries(fileDash, dir) < 0);
  });
});

describe('serializeTree / deserializeTree – round-trip', () => {
  it('round-trips a single file entry', () => {
    const entries: TreeEntry[] = [
      { mode: '100644', name: 'README.md', oid: DUMMY_OID },
    ];
    const raw = serializeTree(entries);
    const tree = deserializeTree(raw);
    assert.equal(tree.entries.length, 1);
    assert.equal(tree.entries[0]?.mode, '100644');
    assert.equal(tree.entries[0]?.name, 'README.md');
    assert.equal(tree.entries[0]?.oid, DUMMY_OID);
  });

  it('round-trips a mixed file/directory tree', () => {
    const entries: TreeEntry[] = [
      { mode: '100644', name: 'file.ts', oid: DUMMY_OID },
      { mode: '040000', name: 'src',     oid: DUMMY_OID_2 },
      { mode: '100755', name: 'run.sh',  oid: DUMMY_OID },
    ];
    const raw = serializeTree(entries);
    const tree = deserializeTree(raw);
    // Entries come back in sorted order
    const names = tree.entries.map(e => e.name);
    assert.deepEqual(names, ['file.ts', 'run.sh', 'src']);
  });

  it('sorts directory entries with virtual trailing slash', () => {
    // "makefile" (file) should come before "src" (dir):
    //   key("makefile")="makefile", key("src")="src/" → m < s
    // "z.ts" (file) should come after "src" (dir).
    const entries: TreeEntry[] = [
      { mode: '040000', name: 'src',     oid: DUMMY_OID_2 },
      { mode: '100644', name: 'z.ts',    oid: DUMMY_OID },
      { mode: '100644', name: 'makefile',oid: DUMMY_OID },
    ];
    const raw = serializeTree(entries);
    const tree = deserializeTree(raw);
    const names = tree.entries.map(e => e.name);
    assert.deepEqual(names, ['makefile', 'src', 'z.ts']);
  });

  it('throws on an invalid mode', () => {
    const entries: TreeEntry[] = [
      { mode: '999999', name: 'bad', oid: DUMMY_OID },
    ];
    assert.throws(() => serializeTree(entries), /Invalid tree entry mode/);
  });

  it('round-trips a symlink entry', () => {
    const entries: TreeEntry[] = [
      { mode: '120000', name: 'link', oid: DUMMY_OID },
    ];
    const raw = serializeTree(entries);
    const tree = deserializeTree(raw);
    assert.equal(tree.entries[0]?.mode, '120000');
  });

  it('deterministically hashes to the same OID for the same logical tree', () => {
    const a: TreeEntry[] = [
      { mode: '100644', name: 'b', oid: DUMMY_OID },
      { mode: '100644', name: 'a', oid: DUMMY_OID_2 },
    ];
    const b: TreeEntry[] = [
      { mode: '100644', name: 'a', oid: DUMMY_OID_2 },
      { mode: '100644', name: 'b', oid: DUMMY_OID },
    ];
    const rawA = serializeTree(a);
    const rawB = serializeTree(b);
    assert.deepEqual(rawA, rawB);
    assert.equal(
      hashObject('tree', rawA, 'sha1'),
      hashObject('tree', rawB, 'sha1'),
    );
  });
});
