/**
 * Tests for push transport — specifically collectObjects and the push workflow.
 *
 * These tests run fully offline (no real HTTP) by testing the
 * collectObjects helper and the push option-building logic.
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { initRepository } from '../../src/repository/init.js';
import { Repository } from '../../src/repository/repository.js';
import { add } from '../../src/plumbing/add.js';
import { commit } from '../../src/plumbing/commit.js';
import { collectObjects } from '../../src/transport/push.js';
import type { Identity } from '../../src/objects/types.js';

const AUTHOR: Identity = {
  name:      'Push Tester',
  email:     'push@example.com',
  timestamp: 1700000000,
  timezone:  '+0000',
};

let tmpDir = '';
let repo: Repository;

before(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), 'git-push-test-'));
  await initRepository({ path: tmpDir });
  repo = await Repository.open(tmpDir);
});

after(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

// ─── collectObjects ──────────────────────────────────────────────────────────

describe('collectObjects', () => {
  let firstCommitOid  = '';
  let secondCommitOid = '';

  before(async () => {
    // First commit
    await writeFile(join(tmpDir, 'hello.txt'), 'hello\n');
    let index = await add([join(tmpDir, 'hello.txt')], repo);
    await repo.saveIndex(index);
    firstCommitOid = await commit({ message: 'first\n', author: AUTHOR, committer: AUTHOR }, repo);

    // Second commit
    await writeFile(join(tmpDir, 'world.txt'), 'world\n');
    index = await add([join(tmpDir, 'world.txt')], repo);
    await repo.saveIndex(index);
    secondCommitOid = await commit({ message: 'second\n', author: AUTHOR, committer: AUTHOR }, repo);
  });

  it('collects all objects when remote has nothing (empty haves)', async () => {
    const objects = await collectObjects(
      repo.db,
      new Set([secondCommitOid]),
      new Set(),
    );
    // Should include: 2 commits + 2 trees + 2 blobs = at least 6 objects
    assert.ok(objects.length >= 6, `Expected at least 6 objects, got ${objects.length}`);
    const types = objects.map(o => o.type);
    assert.ok(types.includes('commit'), 'Should include commits');
    assert.ok(types.includes('tree'),   'Should include trees');
    assert.ok(types.includes('blob'),   'Should include blobs');
  });

  it('skips objects already in haves', async () => {
    // Full push of secondCommitOid with no haves — walks both commits
    const fullObjects = await collectObjects(
      repo.db,
      new Set([secondCommitOid]),
      new Set(),
    );

    // Build haveSet from the first commit's tree
    const haveSet = new Set<string>();
    const firstObj = await repo.db.readObject(firstCommitOid);
    assert.equal(firstObj.type, 'commit');
    haveSet.add(firstCommitOid);
    haveSet.add(firstObj.tree);
    const treeObj = await repo.db.readObject(firstObj.tree);
    assert.equal(treeObj.type, 'tree');
    for (const e of treeObj.entries) haveSet.add(e.oid);

    const incremental = await collectObjects(
      repo.db,
      new Set([secondCommitOid]),
      haveSet,
    );

    // incremental should be a strict subset of fullObjects
    assert.ok(incremental.length > 0, 'Should have some new objects');
    assert.ok(
      incremental.length < fullObjects.length,
      `Should have fewer objects than full push (got ${incremental.length}, full had ${fullObjects.length})`,
    );
    // All returned objects must have valid types
    for (const obj of incremental) {
      assert.ok(['commit', 'tree', 'blob', 'tag'].includes(obj.type));
    }
  });

  it('handles empty tips gracefully', async () => {
    const objects = await collectObjects(repo.db, new Set(), new Set());
    assert.deepEqual(objects, []);
  });

  it('does not include duplicate objects', async () => {
    const objects = await collectObjects(
      repo.db,
      new Set([firstCommitOid, secondCommitOid]),
      new Set(),
    );
    const rawCount  = objects.length;
    // Verify no type+content duplicate (OIDs are content-addressed so
    // duplicates would mean two objects with same content — extremely unlikely
    // in a well-formed repo)
    const seen = new Set<string>();
    for (const obj of objects) {
      const key = `${obj.type}:${obj.data.toString('hex')}`;
      assert.ok(!seen.has(key), `Duplicate object found: ${key}`);
      seen.add(key);
    }
    void rawCount;
  });
});

// ─── push refspec parsing ────────────────────────────────────────────────────

describe('push refspec normalisation', () => {
  it('full local branch refspec is produced for HEAD', async () => {
    // HEAD should point to refs/heads/main (or whatever initRepository created)
    const head = await repo.refs.readHead();
    assert.equal(head.kind, 'symbolic');
    assert.ok(head.ref.startsWith('refs/heads/'), `Expected refs/heads/ prefix, got ${head.ref}`);
  });
});
