import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ObjectDatabase } from '../../src/objects/database.js';
import { hashObjectFromBuffer } from '../../src/plumbing/hash-object.js';
import { catFile } from '../../src/plumbing/cat-file.js';
import { updateIndex } from '../../src/plumbing/update-index.js';
import { writeTree } from '../../src/plumbing/write-tree.js';
import { commitTree } from '../../src/plumbing/commit-tree.js';
import { updateRef as updateRefPlumbing } from '../../src/plumbing/update-ref.js';
import { Refs } from '../../src/refs/index.js';
import { initRepository } from '../../src/repository/init.js';
import type { ParsedIndex } from '../../src/index-file/entry.js';
import { emptyIndex } from '../../src/index-file/index.js';

let tmpDir = '';
let db: ObjectDatabase;

before(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), 'git-plumbing-'));
  db = new ObjectDatabase(join(tmpDir, 'objects'));
});

describe('hash-object (hashObjectFromBuffer)', () => {
  it('returns a 40-char hex OID without writing', async () => {
    const content = Buffer.from('hello world');
    const oid = await hashObjectFromBuffer(content, db, { content, write: false });
    assert.equal(oid.length, 40);
    assert(/^[0-9a-f]+$/.test(oid));
  });

  it('writes to the object database with write=true', async () => {
    const content = Buffer.from('written blob');
    const oid = await hashObjectFromBuffer(content, db, { content, write: true });
    const hasIt = await db.hasLoose(oid);
    assert.equal(hasIt, true);
  });

  it('computes the same OID as Git for a known blob', async () => {
    // git hash-object: blob 5\0hello → b6fc4c620b67d95f953a5c1c1230aaab5db5a1b0
    const content = Buffer.from('hello');
    const oid = await hashObjectFromBuffer(content, db, { content, write: false });
    assert.equal(oid, 'b6fc4c620b67d95f953a5c1c1230aaab5db5a1b0');
  });
});

describe('cat-file', () => {
  it('returns type', async () => {
    const oid = await db.writeBlob(Buffer.from('cat-file content'));
    const result = await catFile(oid, 'type', db);
    assert.equal(result.type, 'blob');
    assert.equal(result.pretty, 'blob');
  });

  it('returns size', async () => {
    const content = Buffer.from('size test content');
    const oid = await db.writeBlob(content);
    const result = await catFile(oid, 'size', db);
    assert.equal(result.size, content.length);
    assert.equal(result.pretty, String(content.length));
  });

  it('returns pretty-printed blob content', async () => {
    const content = Buffer.from('pretty blob');
    const oid = await db.writeBlob(content);
    const result = await catFile(oid, 'pretty', db);
    assert.equal(result.pretty, 'pretty blob');
  });

  it('returns raw payload buffer', async () => {
    const content = Buffer.from('\x00\x01\x02binary');
    const oid = await db.writeBlob(content);
    const result = await catFile(oid, 'raw', db);
    assert.deepEqual(result.data, content);
  });
});

describe('update-index', () => {
  it('adds a cacheinfo entry', async () => {
    const oid = await db.writeBlob(Buffer.from('indexed'));
    let index: ParsedIndex = emptyIndex('sha1');
    index = await updateIndex(index, [
      { op: 'cacheinfo', mode: 0o100644, oid, path: 'file.txt' },
    ]);
    assert.equal(index.entries.length, 1);
    assert.equal(index.entries[0]?.path, 'file.txt');
    assert.equal(index.entries[0]?.oid, oid);
  });

  it('removes an entry', async () => {
    const oid = await db.writeBlob(Buffer.from('to remove'));
    let index: ParsedIndex = emptyIndex('sha1');
    index = await updateIndex(index, [
      { op: 'cacheinfo', mode: 0o100644, oid, path: 'remove.txt' },
    ]);
    index = await updateIndex(index, [{ op: 'remove', path: 'remove.txt' }]);
    assert.equal(index.entries.length, 0);
  });

  it('replaces an entry when added twice', async () => {
    const oid1 = await db.writeBlob(Buffer.from('v1'));
    const oid2 = await db.writeBlob(Buffer.from('v2'));
    let index: ParsedIndex = emptyIndex('sha1');
    index = await updateIndex(index, [
      { op: 'cacheinfo', mode: 0o100644, oid: oid1, path: 'versioned.txt' },
      { op: 'cacheinfo', mode: 0o100644, oid: oid2, path: 'versioned.txt' },
    ]);
    assert.equal(index.entries.length, 1);
    assert.equal(index.entries[0]?.oid, oid2);
  });
});

describe('write-tree', () => {
  it('writes a single-level tree and returns a tree OID', async () => {
    const oid1 = await db.writeBlob(Buffer.from('file a'));
    const oid2 = await db.writeBlob(Buffer.from('file b'));
    let index: ParsedIndex = emptyIndex('sha1');
    index = await updateIndex(index, [
      { op: 'cacheinfo', mode: 0o100644, oid: oid1, path: 'a.txt' },
      { op: 'cacheinfo', mode: 0o100644, oid: oid2, path: 'b.txt' },
    ]);
    const treeOid = await writeTree(index, db);
    assert.equal(treeOid.length, 40);
    const raw = await db.readRaw(treeOid);
    assert.equal(raw.type, 'tree');
  });

  it('writes nested directories recursively', async () => {
    const oid1 = await db.writeBlob(Buffer.from('root'));
    const oid2 = await db.writeBlob(Buffer.from('nested'));
    let index: ParsedIndex = emptyIndex('sha1');
    index = await updateIndex(index, [
      { op: 'cacheinfo', mode: 0o100644, oid: oid1, path: 'root.txt' },
      { op: 'cacheinfo', mode: 0o100644, oid: oid2, path: 'sub/nested.txt' },
    ]);
    const treeOid = await writeTree(index, db);
    const obj = await db.readObject(treeOid);
    assert.equal(obj.type, 'tree');
    if (obj.type === 'tree') {
      const dirEntry = obj.entries.find(e => e.name === 'sub');
      assert(dirEntry !== undefined, 'should have sub/ tree entry');
      assert.equal(dirEntry!.mode, '040000');
    }
  });
});

describe('commit-tree', () => {
  it('creates a root commit with no parents', async () => {
    const oid1 = await db.writeBlob(Buffer.from('hello'));
    let index: ParsedIndex = emptyIndex('sha1');
    index = await updateIndex(index, [
      { op: 'cacheinfo', mode: 0o100644, oid: oid1, path: 'hello.txt' },
    ]);
    const treeOid = await writeTree(index, db);
    const now: import('../../src/objects/types.js').Identity = {
      name: 'Test User',
      email: 'test@example.com',
      timestamp: 1700000000,
      timezone: '+0000',
    };
    const commitOid = await commitTree(
      { tree: treeOid, message: 'Initial commit\n', author: now },
      db,
    );
    assert.equal(commitOid.length, 40);
    const obj = await db.readObject(commitOid);
    assert.equal(obj.type, 'commit');
    if (obj.type === 'commit') {
      assert.equal(obj.tree, treeOid);
      assert.equal(obj.parents.length, 0);
      assert.equal(obj.message, 'Initial commit\n');
    }
  });

  it('creates a merge commit with two parents', async () => {
    const oid1 = await db.writeBlob(Buffer.from('merge'));
    let index: ParsedIndex = emptyIndex('sha1');
    index = await updateIndex(index, [
      { op: 'cacheinfo', mode: 0o100644, oid: oid1, path: 'merge.txt' },
    ]);
    const treeOid = await writeTree(index, db);
    const now: import('../../src/objects/types.js').Identity = {
      name: 'Test User',
      email: 'test@example.com',
      timestamp: 1700000100,
      timezone: '+0000',
    };
    // Create two fake parent commits
    const parent1 = await commitTree(
      { tree: treeOid, message: 'Parent 1\n', author: now },
      db,
    );
    const parent2 = await commitTree(
      { tree: treeOid, message: 'Parent 2\n', author: now },
      db,
    );
    const mergeOid = await commitTree(
      { tree: treeOid, parents: [parent1, parent2], message: 'Merge\n', author: now },
      db,
    );
    const obj = await db.readObject(mergeOid);
    assert.equal(obj.type, 'commit');
    if (obj.type === 'commit') {
      assert.equal(obj.parents.length, 2);
      assert.equal(obj.parents[0], parent1);
      assert.equal(obj.parents[1], parent2);
    }
  });
});

describe('update-ref (plumbing)', () => {
  it('updates a ref and verifies with Refs.resolve', async () => {
    const repoDir = await mkdtemp(join(tmpdir(), 'git-ref-'));
    try {
      const { layout } = await initRepository({ path: repoDir });
      const refs = new Refs(layout);
      const fakeOid = 'a'.repeat(40);
      await updateRefPlumbing({ refName: 'refs/heads/main', newOid: fakeOid }, refs);
      const resolved = await refs.resolve('refs/heads/main');
      assert.equal(resolved, fakeOid);
    } finally {
      await rm(repoDir, { recursive: true });
    }
  });

  it('fails when expectedOid does not match', async () => {
    const repoDir = await mkdtemp(join(tmpdir(), 'git-ref2-'));
    try {
      const { layout } = await initRepository({ path: repoDir });
      const refs = new Refs(layout);
      const oid1 = 'a'.repeat(40);
      const oid2 = 'b'.repeat(40);
      await updateRefPlumbing({ refName: 'refs/heads/main', newOid: oid1 }, refs);
      await assert.rejects(
        () => updateRefPlumbing(
          { refName: 'refs/heads/main', newOid: oid2, expectedOid: 'c'.repeat(40) },
          refs,
        ),
        /expected/,
      );
    } finally {
      await rm(repoDir, { recursive: true });
    }
  });
});
