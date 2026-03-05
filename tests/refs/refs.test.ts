import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { initRepository } from '../../src/repository/init.js';
import { Refs } from '../../src/refs/index.js';
import type { RepositoryLayout } from '../../src/repository/layout.js';

let tmpDir: string;
let layout: RepositoryLayout;
let refs: Refs;

const DUMMY_OID_1 = 'a'.repeat(40);
const DUMMY_OID_2 = 'b'.repeat(40);
const DUMMY_OID_3 = 'c'.repeat(40);

before(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), 'git-refs-'));
  const result = await initRepository({ path: join(tmpDir, 'repo') });
  layout = result.layout;
  refs = new Refs(layout);
});

after(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

describe('HEAD', () => {
  it('reads HEAD as symbolic ref pointing at main on fresh init', async () => {
    const head = await refs.readHead();
    assert.equal(head.kind, 'symbolic');
    if (head.kind === 'symbolic') {
      assert.equal(head.ref, 'refs/heads/main');
    }
  });

  it('resolveHead returns null when the branch has no commits', async () => {
    const oid = await refs.resolveHead();
    assert.equal(oid, null);
  });

  it('setHeadSymbolic changes HEAD', async () => {
    await refs.setHeadSymbolic('refs/heads/feature');
    const head = await refs.readHead();
    assert.equal(head.kind, 'symbolic');
    if (head.kind === 'symbolic') assert.equal(head.ref, 'refs/heads/feature');
    // Restore
    await refs.setHeadSymbolic('refs/heads/main');
  });

  it('detachHead stores a raw OID', async () => {
    await refs.detachHead(DUMMY_OID_1);
    const head = await refs.readHead();
    assert.equal(head.kind, 'detached');
    if (head.kind === 'detached') assert.equal(head.oid, DUMMY_OID_1);
    // Restore
    await refs.setHeadSymbolic('refs/heads/main');
  });
});

describe('updateRef / resolve', () => {
  it('updates and resolves a branch ref', async () => {
    await refs.updateRef('refs/heads/main', DUMMY_OID_1, 'initial commit');
    const oid = await refs.resolve('refs/heads/main');
    assert.equal(oid, DUMMY_OID_1);
  });

  it('overwrites an existing ref', async () => {
    await refs.updateRef('refs/heads/main', DUMMY_OID_2, 'second commit');
    const oid = await refs.resolve('refs/heads/main');
    assert.equal(oid, DUMMY_OID_2);
  });

  it('resolves after HEAD is symbolic (via resolveHead)', async () => {
    await refs.setHeadSymbolic('refs/heads/main');
    const oid = await refs.resolveHead();
    assert.equal(oid, DUMMY_OID_2);
  });

  it('returns null for a non-existent ref', async () => {
    const result = await refs.resolve('refs/heads/nonexistent');
    assert.equal(result, null);
  });

  it('creates a new tag ref', async () => {
    await refs.updateRef('refs/tags/v1.0', DUMMY_OID_1, 'tag v1.0');
    const oid = await refs.resolve('refs/tags/v1.0');
    assert.equal(oid, DUMMY_OID_1);
  });
});

describe('listRefs', () => {
  before(async () => {
    await refs.updateRef('refs/heads/feature-a', DUMMY_OID_1);
    await refs.updateRef('refs/heads/feature-b', DUMMY_OID_2);
    await refs.updateRef('refs/heads/main', DUMMY_OID_3);
  });

  it('lists all refs under refs/heads', async () => {
    const all = await refs.listRefs('refs/heads');
    assert(all.has('refs/heads/main'));
    assert(all.has('refs/heads/feature-a'));
    assert(all.has('refs/heads/feature-b'));
  });

  it('returns correct OIDs in the listing', async () => {
    const all = await refs.listRefs('refs/heads');
    assert.equal(all.get('refs/heads/main'), DUMMY_OID_3);
    assert.equal(all.get('refs/heads/feature-a'), DUMMY_OID_1);
  });

  it('returns empty map for a non-existent prefix', async () => {
    const all = await refs.listRefs('refs/nonexistent');
    assert.equal(all.size, 0);
  });
});

describe('deleteRef', () => {
  it('deletes a branch ref', async () => {
    await refs.updateRef('refs/heads/to-delete', DUMMY_OID_1);
    await refs.deleteRef('refs/heads/to-delete');
    const oid = await refs.resolve('refs/heads/to-delete');
    assert.equal(oid, null);
  });
});
