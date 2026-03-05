import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ObjectDatabase } from '../../src/objects/database.js';
import { hashObject } from '../../src/hash/index.js';
import type { Identity, TreeEntry } from '../../src/objects/types.js';

let tmpDir: string;
let db: ObjectDatabase;

const AUTHOR: Identity = {
  name: 'Test User',
  email: 'test@example.com',
  timestamp: 1709500000,
  timezone: '+0000',
};

before(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), 'git-objects-'));
  db = new ObjectDatabase(tmpDir, 'sha1');
});

after(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

describe('ObjectDatabase – blob', () => {
  it('writes a blob and returns the correct OID', async () => {
    const content = Buffer.from('hello');
    const oid = await db.writeBlob(content);
    // Known SHA-1 for blob "hello"
    assert.equal(oid, 'b6fc4c620b67d95f953a5c1c1230aaab5db5a1b0');
  });

  it('idempotently writes the same blob twice', async () => {
    const content = Buffer.from('hello');
    const oid1 = await db.writeBlob(content);
    const oid2 = await db.writeBlob(content);
    assert.equal(oid1, oid2);
  });

  it('reads back a blob with matching content', async () => {
    const content = Buffer.from('test read-back');
    const oid = await db.writeBlob(content);
    const obj = await db.readObject(oid);
    assert.equal(obj.type, 'blob');
    if (obj.type === 'blob') {
      assert.deepEqual(obj.content, content);
    }
  });

  it('hasLoose returns true after write', async () => {
    const oid = await db.writeBlob(Buffer.from('presence check'));
    assert.equal(await db.hasLoose(oid), true);
  });

  it('hasLoose returns false for a non-existent object', async () => {
    assert.equal(await db.hasLoose('0'.repeat(40)), false);
  });
});

describe('ObjectDatabase – tree', () => {
  it('writes and reads a tree', async () => {
    const blobOid = await db.writeBlob(Buffer.from('file content'));
    const entries: TreeEntry[] = [
      { mode: '100644', name: 'file.txt', oid: blobOid },
    ];
    const treeOid = await db.writeTree(entries);
    const obj = await db.readObject(treeOid);
    assert.equal(obj.type, 'tree');
    if (obj.type === 'tree') {
      assert.equal(obj.entries.length, 1);
      assert.equal(obj.entries[0]?.oid, blobOid);
    }
  });
});

describe('ObjectDatabase – commit', () => {
  it('writes and reads a commit', async () => {
    const blobOid  = await db.writeBlob(Buffer.from('src'));
    const treeOid  = await db.writeTree([{ mode: '100644', name: 'f', oid: blobOid }]);
    const commitOid = await db.writeCommit({
      tree: treeOid,
      parents: [],
      author: AUTHOR,
      committer: AUTHOR,
      message: 'init\n',
    });
    const obj = await db.readObject(commitOid);
    assert.equal(obj.type, 'commit');
    if (obj.type === 'commit') {
      assert.equal(obj.tree, treeOid);
      assert.deepEqual(obj.parents, []);
      assert.equal(obj.message, 'init\n');
    }
  });
});

describe('ObjectDatabase – tag', () => {
  it('writes and reads an annotated tag', async () => {
    const blobOid  = await db.writeBlob(Buffer.from('tagged'));
    const treeOid  = await db.writeTree([{ mode: '100644', name: 'f', oid: blobOid }]);
    const commitOid = await db.writeCommit({
      tree: treeOid,
      parents: [],
      author: AUTHOR,
      committer: AUTHOR,
      message: 'tagged commit\n',
    });
    const tagOid = await db.writeTag({
      object: commitOid,
      objectType: 'commit',
      tag: 'v1.0',
      tagger: AUTHOR,
      message: 'Release\n',
    });
    const obj = await db.readObject(tagOid);
    assert.equal(obj.type, 'tag');
    if (obj.type === 'tag') {
      assert.equal(obj.object, commitOid);
      assert.equal(obj.tag, 'v1.0');
    }
  });
});

describe('ObjectDatabase – typeOf', () => {
  it('returns the correct type without full deserialization', async () => {
    const oid = await db.writeBlob(Buffer.from('type check'));
    assert.equal(await db.typeOf(oid), 'blob');
  });
});

describe('ObjectDatabase – integrity', () => {
  it('throws when reading a non-existent object', async () => {
    await assert.rejects(
      () => db.readRaw('deadbeef' + '0'.repeat(32)),
      /ENOENT|Object not found/,
    );
  });
});
