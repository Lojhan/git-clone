/**
 * Integration tests for the full add → commit → checkout workflow.
 *
 * These tests exercise:
 *   - add()        — stage files from the worktree
 *   - commit()     — write-tree + commit-tree + advance HEAD
 *   - checkout()   — materialise tree to disk
 *   - Repository   — open(), getIndex(), saveIndex()
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { initRepository } from '../../src/repository/init.js';
import { Repository } from '../../src/repository/repository.js';
import { add } from '../../src/plumbing/add.js';
import { commit } from '../../src/plumbing/commit.js';
import { checkout, checkoutTree } from '../../src/plumbing/checkout.js';
import type { Identity } from '../../src/objects/types.js';

const AUTHOR: Identity = {
  name:      'Test User',
  email:     'test@example.com',
  timestamp: 1700000000,
  timezone:  '+0000',
};

// Shared tmp directories for the whole test suite
let repoDir = '';
let checkoutDir = '';

before(async () => {
  repoDir     = await mkdtemp(join(tmpdir(), 'git-workflow-'));
  checkoutDir = await mkdtemp(join(tmpdir(), 'git-checkout-'));
});

after(async () => {
  await rm(repoDir,     { recursive: true, force: true });
  await rm(checkoutDir, { recursive: true, force: true });
});

// ─── Repository.open ────────────────────────────────────────────────────────

describe('Repository.open', () => {
  it('opens an existing repo', async () => {
    await initRepository({ path: repoDir });
    const repo = await Repository.open(repoDir);
    assert.ok(repo);
    assert.equal(repo.layout.workdir, repoDir);
  });

  it('throws for a path with no .git', async () => {
    const empty = await mkdtemp(join(tmpdir(), 'git-empty-'));
    try {
      await assert.rejects(() => Repository.open(empty), /Not a git repository/);
    } finally {
      await rm(empty, { recursive: true });
    }
  });

  it('searches upward from a subdirectory', async () => {
    const sub = join(repoDir, 'deeply', 'nested', 'path');
    await mkdir(sub, { recursive: true });
    const repo = await Repository.open(sub);
    assert.equal(repo.layout.workdir, repoDir);
  });
});

// ─── add ────────────────────────────────────────────────────────────────────

describe('add', () => {
  it('stages a single file and writes a blob', async () => {
    const repo = Repository.at(repoDir);
    await writeFile(join(repoDir, 'hello.txt'), 'Hello, world!\n', 'utf8');
    const index = await add(['hello.txt'], repo);
    assert.equal(index.entries.length, 1);
    assert.equal(index.entries[0]?.path, 'hello.txt');
    const oid = index.entries[0]?.oid;
    assert.equal(oid.length, 40);
    const exists = await repo.db.hasLoose(oid);
    assert.equal(exists, true);
  });

  it('replaces an existing entry for the same path', async () => {
    const repo = Repository.at(repoDir);
    await writeFile(join(repoDir, 'hello.txt'), 'Updated content\n', 'utf8');
    const index1 = await add(['hello.txt'], repo);
    const oid1 = index1.entries[0]?.oid;
    await writeFile(join(repoDir, 'hello.txt'), 'Changed again\n', 'utf8');
    const index2 = await add(['hello.txt'], repo);
    const oid2 = index2.entries[0]?.oid;
    assert.notEqual(oid1, oid2);
    assert.equal(index2.entries.filter(e => e.path === 'hello.txt').length, 1);
  });

  it('stages multiple files', async () => {
    const repo = Repository.at(repoDir);
    await writeFile(join(repoDir, 'a.txt'), 'a\n', 'utf8');
    await writeFile(join(repoDir, 'b.txt'), 'b\n', 'utf8');
    const index = await add(['a.txt', 'b.txt'], repo);
    const paths = index.entries.map(e => e.path);
    assert(paths.includes('a.txt'));
    assert(paths.includes('b.txt'));
  });

  it('recurses into directories', async () => {
    const repo = Repository.at(repoDir);
    await mkdir(join(repoDir, 'src'), { recursive: true });
    await writeFile(join(repoDir, 'src', 'main.ts'), 'export {};\n', 'utf8');
    const index = await add(['src'], repo);
    const paths = index.entries.map(e => e.path);
    assert(paths.some(p => p.includes('src/main.ts') || p.includes('src\\main.ts')));
  });
});

// ─── commit ─────────────────────────────────────────────────────────────────

describe('commit', () => {
  it('creates a root commit (no parents)', async () => {
    const repo = Repository.at(repoDir);
    // Create a fresh repo for this test
    const commitRepoDir = await mkdtemp(join(tmpdir(), 'git-commit-'));
    try {
      await initRepository({ path: commitRepoDir });
      const commitRepo = Repository.at(commitRepoDir);
      await writeFile(join(commitRepoDir, 'README.md'), '# Test\n', 'utf8');
      const index = await add(['README.md'], commitRepo);
      await commitRepo.saveIndex(index);

      const commitOid = await commit(
        { message: 'Initial commit\n', author: AUTHOR },
        commitRepo,
      );

      assert.equal(commitOid.length, 40);

      // The commit object should exist and be readable
      const obj = await commitRepo.db.readObject(commitOid);
      assert.equal(obj.type, 'commit');
      if (obj.type === 'commit') {
        assert.equal(obj.parents.length, 0);
        assert.equal(obj.message, 'Initial commit\n');
        assert.equal(obj.author.name, 'Test User');
      }
    } finally {
      await rm(commitRepoDir, { recursive: true });
    }
  });

  it('advances HEAD ref after commit', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'git-head-'));
    try {
      await initRepository({ path: dir });
      const repo = Repository.at(dir);
      await writeFile(join(dir, 'file.txt'), 'content\n', 'utf8');
      const index = await add(['file.txt'], repo);
      await repo.saveIndex(index);

      const commitOid = await commit({ message: 'initial\n', author: AUTHOR }, repo);

      // HEAD should now resolve to the commit OID
      const headOid = await repo.resolveHead();
      assert.equal(headOid, commitOid);
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  it('creates a child commit with one parent', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'git-parent-'));
    try {
      await initRepository({ path: dir });
      const repo = Repository.at(dir);

      // First commit
      await writeFile(join(dir, 'v1.txt'), 'v1\n', 'utf8');
      let index = await add(['v1.txt'], repo);
      await repo.saveIndex(index);
      const c1 = await commit({ message: 'first\n', author: AUTHOR }, repo);

      // Second commit
      await writeFile(join(dir, 'v2.txt'), 'v2\n', 'utf8');
      index = await add(['v2.txt'], repo);
      await repo.saveIndex(index);
      const c2 = await commit({ message: 'second\n', author: AUTHOR }, repo);

      const obj2 = await repo.db.readObject(c2);
      assert.equal(obj2.type, 'commit');
      if (obj2.type === 'commit') {
        assert.equal(obj2.parents.length, 1);
        assert.equal(obj2.parents[0], c1);
      }
    } finally {
      await rm(dir, { recursive: true });
    }
  });
});

// ─── checkout ───────────────────────────────────────────────────────────────

describe('checkout', () => {
  it('writes blobs from tree to disk', async () => {
    const srcDir = await mkdtemp(join(tmpdir(), 'git-src-'));
    const dstDir = await mkdtemp(join(tmpdir(), 'git-dst-'));
    try {
      await initRepository({ path: srcDir });
      const repo = Repository.at(srcDir);

      await writeFile(join(srcDir, 'greeting.txt'), 'Hello!\n', 'utf8');
      const index = await add(['greeting.txt'], repo);
      await repo.saveIndex(index);
      await commit({ message: 'add greeting\n', author: AUTHOR }, repo);

      await checkout(repo, dstDir);

      const content = await readFile(join(dstDir, 'greeting.txt'), 'utf8');
      assert.equal(content, 'Hello!\n');
    } finally {
      await rm(srcDir, { recursive: true });
      await rm(dstDir, { recursive: true });
    }
  });

  it('creates subdirectories for nested entries', async () => {
    const srcDir = await mkdtemp(join(tmpdir(), 'git-nested-'));
    const dstDir = await mkdtemp(join(tmpdir(), 'git-nested-dst-'));
    try {
      await initRepository({ path: srcDir });
      const repo = Repository.at(srcDir);

      await mkdir(join(srcDir, 'src'), { recursive: true });
      await writeFile(join(srcDir, 'src', 'index.ts'), 'export {};\n', 'utf8');
      const index = await add(['src'], repo);
      await repo.saveIndex(index);
      await commit({ message: 'add src\n', author: AUTHOR }, repo);

      await checkout(repo, dstDir);

      const content = await readFile(join(dstDir, 'src', 'index.ts'), 'utf8');
      assert.equal(content, 'export {};\n');
    } finally {
      await rm(srcDir, { recursive: true });
      await rm(dstDir, { recursive: true });
    }
  });

  it('returns null for empty repo (no HEAD commit)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'git-empty2-'));
    try {
      await initRepository({ path: dir });
      const repo = Repository.at(dir);
      const result = await checkout(repo);
      assert.equal(result, null);
    } finally {
      await rm(dir, { recursive: true });
    }
  });
});

// ─── Pack object lookup integration ─────────────────────────────────────────

describe('ObjectDatabase pack lookup', () => {
  it('reads an object from a packfile after loose objects are moved', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'git-pack-'));
    try {
      await initRepository({ path: dir });
      const repo = Repository.at(dir);

      // Write some blobs
      const oid1 = await repo.db.writeBlob(Buffer.from('content 1'));
      const oid2 = await repo.db.writeBlob(Buffer.from('content 2'));

      // Build a packfile containing these objects
      const { buildPackfile } = await import('../../src/pack/packfile.js');
      const objects = [
        { type: 'blob' as const, data: Buffer.from('content 1') },
        { type: 'blob' as const, data: Buffer.from('content 2') },
      ];
      const { pack, offsets } = await buildPackfile(objects, 'sha1');

      // Save pack + build index
      const { buildPackIndex } = await import('../../src/pack/packindex.js');
      const entries = offsets.map((packOffset, i) => ({
        oid:        i === 0 ? oid1 : oid2,
        packOffset,
        crc32:      0,
        type:       'blob' as const,
        data:       Buffer.from(i === 0 ? 'content 1' : 'content 2'),
      }));
      const idxBuf = buildPackIndex(entries, pack, 'sha1');

      const { mkdir: mkdirFs, writeFile: wf } = await import('node:fs/promises');
      const packDir = join(dir, '.git', 'objects', 'pack');
      await mkdirFs(packDir, { recursive: true });
      const name = 'pack-test';
      await wf(join(packDir, `${name}.pack`), pack);
      await wf(join(packDir, `${name}.idx`), idxBuf);

      // Now remove the loose objects so only pack is available
      const { rm: rmFs } = await import('node:fs/promises');
      await rmFs(repo.db.loosePath(oid1));
      await rmFs(repo.db.loosePath(oid2));

      // Verify objects are readable via pack lookup
      const obj1 = await repo.db.readRaw(oid1);
      assert.equal(obj1.type, 'blob');
      assert.equal(obj1.content.toString('utf8'), 'content 1');

      const obj2 = await repo.db.readRaw(oid2);
      assert.equal(obj2.content.toString('utf8'), 'content 2');
    } finally {
      await rm(dir, { recursive: true });
    }
  });
});
