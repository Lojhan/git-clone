import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseConfig,
  getConfigValue,
  getBool,
  getInt,
  getUserIdentity,
  setConfigValue,
  serializeConfig,
  parseConfig as parse,
  getRemote,
  listRemotes,
} from '../../src/config/index.js';

const SAMPLE_CONFIG = `
[core]
\trepositoryformatversion = 0
\tfilemode = true
\tbare = false
\tlogallrefupdates = true

[user]
\tname = Ada Lovelace
\temail = ada@example.com

[remote "origin"]
\turl = https://github.com/example/repo.git
\tfetch = +refs/heads/*:refs/remotes/origin/*

[branch "main"]
\tremote = origin
\tmerge = refs/heads/main

[extensions]
\tobjectFormat = sha256
`;

describe('parseConfig', () => {
  it('parses section headers without subsection', () => {
    const config = parseConfig('[core]\n\tbare = true\n');
    assert.equal(config.length, 1);
    assert.equal(config[0]!.name, 'core');
    assert.equal(config[0]!.subsection, undefined);
  });

  it('parses section headers with quoted subsection', () => {
    const config = parseConfig('[remote "origin"]\n\turl = https://example.com\n');
    assert.equal(config[0]!.name, 'remote');
    assert.equal(config[0]!.subsection, 'origin');
  });

  it('parses key=value entries', () => {
    const config = parseConfig('[core]\n\tbare = false\n\tfilemode = true\n');
    assert.equal(config[0]!.entries.get('bare'), 'false');
    assert.equal(config[0]!.entries.get('filemode'), 'true');
  });

  it('is case-insensitive for keys', () => {
    const config = parseConfig('[core]\n\tBARE = true\n');
    assert.equal(config[0]!.entries.get('bare'), 'true');
  });

  it('strips surrounding quotes from values', () => {
    const config = parseConfig('[user]\n\tname = "Ada Lovelace"\n');
    assert.equal(config[0]!.entries.get('name'), 'Ada Lovelace');
  });

  it('skips comment lines', () => {
    const config = parseConfig('# comment\n[core]\n; another comment\n\tbare = false\n');
    assert.equal(config.length, 1);
    assert.equal(config[0]!.entries.size, 1);
  });

  it('parses the full sample config', () => {
    const config = parseConfig(SAMPLE_CONFIG);
    assert(config.length >= 4);
  });
});

describe('getConfigValue', () => {
  it('resolves simple section.key', () => {
    const config = parseConfig(SAMPLE_CONFIG);
    assert.equal(getConfigValue(config, 'core.bare'), 'false');
    assert.equal(getConfigValue(config, 'user.name'), 'Ada Lovelace');
    assert.equal(getConfigValue(config, 'user.email'), 'ada@example.com');
  });

  it('resolves section.subsection.key', () => {
    const config = parseConfig(SAMPLE_CONFIG);
    assert.equal(getConfigValue(config, 'remote.origin.url'), 'https://github.com/example/repo.git');
    assert.equal(getConfigValue(config, 'branch.main.remote'), 'origin');
  });

  it('returns undefined for missing keys', () => {
    const config = parseConfig(SAMPLE_CONFIG);
    assert.equal(getConfigValue(config, 'core.nosuchkey'), undefined);
    assert.equal(getConfigValue(config, 'remote.upstream.url'), undefined);
  });

  it('last value wins for duplicate keys', () => {
    const config = parseConfig('[core]\n\tbare = false\n[core]\n\tbare = true\n');
    assert.equal(getConfigValue(config, 'core.bare'), 'true');
  });
});

describe('getBool / getInt', () => {
  it('getBool returns true for "true"/"yes"/"1"/"on"', () => {
    for (const v of ['true', 'yes', '1', 'on']) {
      const config = parseConfig(`[x]\n\tk = ${v}\n`);
      assert.equal(getBool(config, 'x.k'), true, `Expected true for value ${v}`);
    }
  });

  it('getBool returns false for other values', () => {
    const config = parseConfig('[x]\n\tk = false\n');
    assert.equal(getBool(config, 'x.k'), false);
  });

  it('getBool returns fallback for missing key', () => {
    const config: ReturnType<typeof parseConfig> = [];
    assert.equal(getBool(config, 'x.k', true), true);
    assert.equal(getBool(config, 'x.k', false), false);
  });

  it('getInt parses integer values', () => {
    const config = parseConfig('[pack]\n\tcompression = 6\n');
    assert.equal(getInt(config, 'pack.compression'), 6);
  });

  it('getInt returns fallback for missing key', () => {
    const config: ReturnType<typeof parseConfig> = [];
    assert.equal(getInt(config, 'x.k', 42), 42);
  });
});

describe('getUserIdentity', () => {
  it('returns name and email from config', () => {
    const config = parseConfig(SAMPLE_CONFIG);
    const id = getUserIdentity(config);
    assert.equal(id.name, 'Ada Lovelace');
    assert.equal(id.email, 'ada@example.com');
  });

  it('throws if user.name is missing', () => {
    const config = parseConfig('[user]\n\temail = a@b.com\n');
    assert.throws(() => getUserIdentity(config), /user\.name/);
  });

  it('throws if user.email is missing', () => {
    const config = parseConfig('[user]\n\tname = Ada\n');
    assert.throws(() => getUserIdentity(config), /user\.email/);
  });
});

describe('getRemote / listRemotes', () => {
  it('getRemote returns the url and fetch refspec', () => {
    const config = parseConfig(SAMPLE_CONFIG);
    const remote = getRemote(config);
    assert(remote !== undefined);
    assert.equal(remote!.url, 'https://github.com/example/repo.git');
    assert.equal(remote!.fetch, '+refs/heads/*:refs/remotes/origin/*');
  });

  it('getRemote returns undefined for non-existent remote', () => {
    const config = parseConfig(SAMPLE_CONFIG);
    assert.equal(getRemote(config, 'upstream'), undefined);
  });

  it('listRemotes returns all remotes', () => {
    const config = parseConfig(SAMPLE_CONFIG);
    const remotes = listRemotes(config);
    assert.equal(remotes.length, 1);
    assert.equal(remotes[0]!.name, 'origin');
  });
});

describe('setConfigValue / serializeConfig', () => {
  it('adds a new key to an existing section', () => {
    const config = parseConfig('[core]\n\tbare = false\n');
    setConfigValue(config, 'core.logallrefupdates', 'true');
    assert.equal(getConfigValue(config, 'core.logallrefupdates'), 'true');
  });

  it('creates a new section if needed', () => {
    const config: ReturnType<typeof parseConfig> = [];
    setConfigValue(config, 'user.name', 'Alan Turing');
    assert.equal(getConfigValue(config, 'user.name'), 'Alan Turing');
  });

  it('creates a subsection entry', () => {
    const config: ReturnType<typeof parseConfig> = [];
    setConfigValue(config, 'remote.origin.url', 'https://example.com/repo.git');
    assert.equal(getConfigValue(config, 'remote.origin.url'), 'https://example.com/repo.git');
  });

  it('serializeConfig round-trips via parseConfig', () => {
    const orig = parseConfig(SAMPLE_CONFIG);
    const serialized = serializeConfig(orig);
    const reparsed = parseConfig(serialized);
    assert.equal(
      getConfigValue(reparsed, 'user.email'),
      getConfigValue(orig, 'user.email'),
    );
    assert.equal(
      getConfigValue(reparsed, 'remote.origin.url'),
      getConfigValue(orig, 'remote.origin.url'),
    );
  });
});
