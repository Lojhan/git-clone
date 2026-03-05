import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  serializeCommit,
  deserializeCommit,
  formatIdentity,
  parseIdentity,
} from '../../src/objects/commit.js';
import type { Commit, Identity } from '../../src/objects/types.js';

const DUMMY_OID  = '0'.repeat(40);
const DUMMY_OID2 = '1'.repeat(40);

const AUTHOR: Identity = {
  name: 'Alice Doe',
  email: 'alice@example.com',
  timestamp: 1709500000,
  timezone: '+0000',
};

const COMMITTER: Identity = {
  name: 'Bob Build',
  email: 'bob@ci.example.com',
  timestamp: 1709500100,
  timezone: '-0500',
};

const BASE_COMMIT: Commit = {
  type: 'commit',
  tree: DUMMY_OID,
  parents: [],
  author: AUTHOR,
  committer: COMMITTER,
  message: 'Initial commit\n',
};

describe('formatIdentity / parseIdentity', () => {
  it('round-trips a simple identity', () => {
    const s = formatIdentity(AUTHOR);
    const parsed = parseIdentity(s);
    assert.deepEqual(parsed, AUTHOR);
  });

  it('handles negative timezone offset', () => {
    const id: Identity = { name: 'Dev', email: 'd@x.io', timestamp: 1000, timezone: '-0700' };
    assert.deepEqual(parseIdentity(formatIdentity(id)), id);
  });

  it('throws on malformed identity string', () => {
    assert.throws(() => parseIdentity('bad format'), /Cannot parse identity/);
  });
});

describe('serializeCommit / deserializeCommit', () => {
  it('round-trips a root commit (no parents)', () => {
    const raw = serializeCommit(BASE_COMMIT);
    const parsed = deserializeCommit(raw);
    assert.equal(parsed.type, 'commit');
    assert.equal(parsed.tree, DUMMY_OID);
    assert.deepEqual(parsed.parents, []);
    assert.deepEqual(parsed.author, AUTHOR);
    assert.deepEqual(parsed.committer, COMMITTER);
    assert.equal(parsed.message, 'Initial commit\n');
  });

  it('round-trips a commit with one parent', () => {
    const commit: Commit = { ...BASE_COMMIT, parents: [DUMMY_OID2] };
    const parsed = deserializeCommit(serializeCommit(commit));
    assert.deepEqual(parsed.parents, [DUMMY_OID2]);
  });

  it('round-trips a merge commit (two parents)', () => {
    const commit: Commit = { ...BASE_COMMIT, parents: [DUMMY_OID, DUMMY_OID2] };
    const parsed = deserializeCommit(serializeCommit(commit));
    assert.equal(parsed.parents.length, 2);
    assert.equal(parsed.parents[0], DUMMY_OID);
    assert.equal(parsed.parents[1], DUMMY_OID2);
  });

  it('round-trips a commit with a GPG signature', () => {
    const sig = '-----BEGIN PGP SIGNATURE-----\nhash\n-----END PGP SIGNATURE-----';
    const commit: Commit = { ...BASE_COMMIT, gpgSig: sig };
    const parsed = deserializeCommit(serializeCommit(commit));
    assert.equal(parsed.gpgSig, sig);
  });

  it('round-trips a multiline commit message', () => {
    const commit: Commit = {
      ...BASE_COMMIT,
      message: 'Subject line\n\nBody paragraph one.\nBody paragraph two.\n',
    };
    const parsed = deserializeCommit(serializeCommit(commit));
    assert.equal(parsed.message, commit.message);
  });

  it('throws on a commit missing the tree header', () => {
    assert.throws(
      () => deserializeCommit(Buffer.from('author A <a@b.com> 1 +0000\n\nmsg')),
      /missing tree header/,
    );
  });
});
