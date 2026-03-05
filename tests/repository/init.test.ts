import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { constants } from 'node:fs';
import { initRepository } from '../../src/repository/init.js';
import type { RepositoryLayout } from '../../src/repository/layout.js';

let tmpDir: string;

before(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), 'git-init-'));
});

after(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

describe('initRepository – non-bare', () => {
  let layout: RepositoryLayout;
  let repoPath: string;

  before(async () => {
    repoPath = join(tmpDir, 'non-bare');
    const result = await initRepository({ path: repoPath });
    layout = result.layout;
  });

  it('reports created=true on first init', async () => {
    const repoPath2 = join(tmpDir, 'non-bare-fresh');
    const result = await initRepository({ path: repoPath2 });
    assert.equal(result.created, true);
  });

  it('creates the .git directory', async () => {
    await access(layout.gitDir, constants.F_OK);
  });

  it('creates .git/objects', async () => {
    await access(layout.objectsDir, constants.F_OK);
  });

  it('creates .git/objects/pack', async () => {
    await access(layout.objectsPackDir, constants.F_OK);
  });

  it('creates .git/refs/heads', async () => {
    await access(layout.refsHeadsDir, constants.F_OK);
  });

  it('creates .git/refs/tags', async () => {
    await access(layout.refsTagsDir, constants.F_OK);
  });

  it('writes HEAD pointing at main', async () => {
    const head = await readFile(layout.headFile, 'utf8');
    assert.equal(head.trim(), 'ref: refs/heads/main');
  });

  it('writes a config file', async () => {
    const config = await readFile(layout.configFile, 'utf8');
    assert.match(config, /repositoryformatversion = 0/);
    assert.match(config, /bare = false/);
  });

  it('writes info/exclude', async () => {
    await access(layout.infoExcludeFile, constants.F_OK);
  });

  it('supports custom initial branch name', async () => {
    const p = join(tmpDir, 'custom-branch');
    const { layout: l } = await initRepository({ path: p, initialBranch: 'trunk' });
    const head = await readFile(l.headFile, 'utf8');
    assert.equal(head.trim(), 'ref: refs/heads/trunk');
  });

  it('is idempotent (init twice does not throw)', async () => {
    const p = join(tmpDir, 'idempotent');
    await initRepository({ path: p });
    const { created } = await initRepository({ path: p });
    assert.equal(created, false);
  });
});

describe('initRepository – bare', () => {
  it('creates a bare repository (no working tree)', async () => {
    const p = join(tmpDir, 'bare-repo');
    const { layout } = await initRepository({ path: p, bare: true });
    // In a bare repo, gitDir === workdir
    assert.equal(layout.gitDir, p);
    await access(join(p, 'objects'), constants.F_OK);
    const config = await readFile(join(p, 'config'), 'utf8');
    assert.match(config, /bare = true/);
  });
});

describe('initRepository – SHA-256', () => {
  it('writes objectFormat extension for sha256', async () => {
    const p = join(tmpDir, 'sha256-repo');
    const { layout } = await initRepository({ path: p, algo: 'sha256' });
    const config = await readFile(layout.configFile, 'utf8');
    assert.match(config, /objectFormat = sha256/);
  });
});
