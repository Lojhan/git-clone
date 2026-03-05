import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { emptyIndex, stageEntry, removeEntry, parseIndex, writeIndex } from '../../src/index-file/index.js';
import type { IndexEntry } from '../../src/index-file/entry.js';
import { INDEX_MODE_REGULAR_FILE } from '../../src/index-file/entry.js';

const DUMMY_OID = 'a'.repeat(40);

function makeEntry(path: string, overrides: Partial<IndexEntry> = {}): IndexEntry {
  return {
    ctimeSec: 1709500000,
    ctimeNsec: 0,
    mtimeSec: 1709500000,
    mtimeNsec: 0,
    dev: 0,
    ino: 0,
    mode: INDEX_MODE_REGULAR_FILE,
    uid: 0,
    gid: 0,
    size: 0,
    oid: DUMMY_OID,
    assumeValid: false,
    stage: 0,
    path,
    ...overrides,
  };
}

describe('emptyIndex', () => {
  it('creates a v2 SHA-1 index with no entries', () => {
    const idx = emptyIndex();
    assert.equal(idx.version, 2);
    assert.equal(idx.algo, 'sha1');
    assert.equal(idx.entries.length, 0);
  });
});

describe('stageEntry', () => {
  it('adds a new entry', () => {
    const idx = stageEntry(emptyIndex(), makeEntry('src/main.ts'));
    assert.equal(idx.entries.length, 1);
    assert.equal(idx.entries[0]?.path, 'src/main.ts');
  });

  it('replaces an existing entry at the same path and stage', () => {
    const e1 = makeEntry('file.ts', { oid: 'a'.repeat(40) });
    const e2 = makeEntry('file.ts', { oid: 'b'.repeat(40) });
    const idx = stageEntry(stageEntry(emptyIndex(), e1), e2);
    assert.equal(idx.entries.length, 1);
    assert.equal(idx.entries[0]?.oid, 'b'.repeat(40));
  });

  it('keeps different stages as separate entries', () => {
    let idx = emptyIndex();
    idx = stageEntry(idx, makeEntry('conflict.ts', { stage: 1, oid: 'a'.repeat(40) }));
    idx = stageEntry(idx, makeEntry('conflict.ts', { stage: 2, oid: 'b'.repeat(40) }));
    idx = stageEntry(idx, makeEntry('conflict.ts', { stage: 3, oid: 'c'.repeat(40) }));
    assert.equal(idx.entries.length, 3);
  });
});

describe('removeEntry', () => {
  it('removes all stages for a path', () => {
    let idx = emptyIndex();
    idx = stageEntry(idx, makeEntry('a', { stage: 1, oid: 'a'.repeat(40) }));
    idx = stageEntry(idx, makeEntry('a', { stage: 2, oid: 'b'.repeat(40) }));
    idx = stageEntry(idx, makeEntry('b', { stage: 0, oid: 'c'.repeat(40) }));
    idx = removeEntry(idx, 'a');
    assert.equal(idx.entries.length, 1);
    assert.equal(idx.entries[0]?.path, 'b');
  });
});

describe('writeIndex / parseIndex round-trip (v2, sha1)', () => {
  const makeBasicIndex = () => {
    let idx = emptyIndex('sha1');
    idx = stageEntry(idx, makeEntry('src/main.ts'));
    idx = stageEntry(idx, makeEntry('README.md', { size: 42 }));
    return idx;
  };

  it('round-trips entry count', () => {
    const orig = makeBasicIndex();
    const buf = writeIndex(orig);
    const parsed = parseIndex(buf, 'sha1');
    assert.equal(parsed.entries.length, 2);
  });

  it('round-trips entry paths (sorted)', () => {
    const orig = makeBasicIndex();
    const buf = writeIndex(orig);
    const parsed = parseIndex(buf, 'sha1');
    // After sort: README.md < src/main.ts
    const paths = parsed.entries.map(e => e.path);
    assert.deepEqual(paths, ['README.md', 'src/main.ts']);
  });

  it('round-trips entry fields', () => {
    const orig = makeBasicIndex();
    const buf = writeIndex(orig);
    const parsed = parseIndex(buf, 'sha1');
    const readme = parsed.entries.find(e => e.path === 'README.md');
    assert.ok(readme, 'README.md entry should exist');
    assert.equal(readme.size, 42);
    assert.equal(readme.mode, INDEX_MODE_REGULAR_FILE);
    assert.equal(readme.oid, DUMMY_OID);
    assert.equal(readme.stage, 0);
    assert.equal(readme.assumeValid, false);
  });

  it('round-trips conflict stages', () => {
    let idx = emptyIndex('sha1');
    idx = stageEntry(idx, makeEntry('conflict.ts', { stage: 1, oid: 'a'.repeat(40) }));
    idx = stageEntry(idx, makeEntry('conflict.ts', { stage: 2, oid: 'b'.repeat(40) }));
    idx = stageEntry(idx, makeEntry('conflict.ts', { stage: 3, oid: 'c'.repeat(40) }));
    const buf = writeIndex(idx);
    const parsed = parseIndex(buf, 'sha1');
    assert.equal(parsed.entries.length, 3);
    const stages = parsed.entries.map(e => e.stage).sort();
    assert.deepEqual(stages, [1, 2, 3]);
  });

  it('throws on a tampered checksum', () => {
    const buf = writeIndex(makeBasicIndex());
    // Tamper the last byte of the buffer
    buf[buf.length - 1] ^= 0xff;
    assert.throws(() => parseIndex(buf, 'sha1'), /checksum mismatch/);
  });

  it('throws on wrong DIRC signature', () => {
    const buf = writeIndex(makeBasicIndex());
    buf.write('DIRT', 0, 'ascii'); // corrupt signature
    assert.throws(() => parseIndex(buf, 'sha1'), /Not a DIRC/);
  });

  it('entries are padded to 8-byte boundaries', () => {
    // We verify indirectly: the round-trip produces the correct entry count
    let idx = emptyIndex('sha1');
    // Path lengths that create different padding scenarios
    for (const p of ['a', 'ab', 'abc', 'abcd', 'abcde', 'abcdef', 'abcdefg']) {
      idx = stageEntry(idx, makeEntry(p));
    }
    const buf = writeIndex(idx);
    const parsed = parseIndex(buf, 'sha1');
    assert.equal(parsed.entries.length, 7);
  });
});

describe('writeIndex / parseIndex round-trip (v3, extended flags)', () => {
  it('round-trips skip-worktree flag', () => {
    let idx: typeof emptyIndex extends () => infer R ? R : never = emptyIndex('sha1');
    idx = { ...idx, version: 3 };
    idx = stageEntry(idx, makeEntry('sparse.ts', { skipWorktree: true }));
    const buf = writeIndex(idx);
    const parsed = parseIndex(buf, 'sha1');
    assert.equal(parsed.entries[0]?.skipWorktree, true);
  });

  it('round-trips intent-to-add flag', () => {
    let idx = { ...emptyIndex('sha1'), version: 3 as const };
    idx = { ...idx, entries: [...idx.entries, makeEntry('new.ts', { intentToAdd: true })] };
    const buf = writeIndex(idx);
    const parsed = parseIndex(buf, 'sha1');
    assert.equal(parsed.entries[0]?.intentToAdd, true);
  });
});

describe('writeIndex – entries are sorted', () => {
  it('sorts entries by path unsigned byte order', () => {
    let idx = emptyIndex('sha1');
    idx = stageEntry(idx, makeEntry('z.ts'));
    idx = stageEntry(idx, makeEntry('A.ts'));
    idx = stageEntry(idx, makeEntry('a.ts'));
    const buf = writeIndex(idx);
    const parsed = parseIndex(buf, 'sha1');
    // Uppercase 'A' (0x41) < lowercase 'a' (0x61) < 'z' (0x7a)
    assert.deepEqual(parsed.entries.map(e => e.path), ['A.ts', 'a.ts', 'z.ts']);
  });
});
