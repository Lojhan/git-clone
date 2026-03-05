import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  hashObject,
  hashObjectBuffer,
  buildHeader,
  hexToBuffer,
  bufferToHex,
  algorithmFromOid,
  HASH_BYTE_LEN,
} from '../../src/hash/index.js';

describe('buildHeader', () => {
  it('produces the correct ASCII header', () => {
    const h = buildHeader('blob', 5);
    assert.equal(h.toString(), 'blob 5\0');
  });

  it('includes NUL byte as terminator', () => {
    const h = buildHeader('tree', 0);
    assert.equal(h[h.length - 1], 0x00);
  });
});

describe('hashObject – SHA-1', () => {
  // Known SHA-1: echo -n "blob 5\0hello" | sha1sum → b6fc4c620b67d95f953a5c1c1230aaab5db5a1b0
  it('produces the known SHA-1 for "hello"', () => {
    const content = Buffer.from('hello');
    const oid = hashObject('blob', content, 'sha1');
    assert.equal(oid, 'b6fc4c620b67d95f953a5c1c1230aaab5db5a1b0');
  });

  it('returns a 40-character hex string', () => {
    const oid = hashObject('blob', Buffer.from('test'), 'sha1');
    assert.equal(oid.length, 40);
    assert.match(oid, /^[0-9a-f]{40}$/);
  });

  it('same content → same OID (deduplication guarantee)', () => {
    const a = hashObject('blob', Buffer.from('same content'), 'sha1');
    const b = hashObject('blob', Buffer.from('same content'), 'sha1');
    assert.equal(a, b);
  });

  it('different type → different OID', () => {
    const content = Buffer.from('abc');
    const blobOid = hashObject('blob', content, 'sha1');
    const treeOid = hashObject('tree', content, 'sha1');
    assert.notEqual(blobOid, treeOid);
  });
});

describe('hashObject – SHA-256', () => {
  it('returns a 64-character hex string', () => {
    const oid = hashObject('blob', Buffer.from('hello'), 'sha256');
    assert.equal(oid.length, 64);
    assert.match(oid, /^[0-9a-f]{64}$/);
  });

  it('SHA-1 and SHA-256 produce different OIDs for the same content', () => {
    const content = Buffer.from('hello');
    const sha1 = hashObject('blob', content, 'sha1');
    const sha256 = hashObject('blob', content, 'sha256');
    assert.notEqual(sha1, sha256);
  });
});

describe('hashObjectBuffer', () => {
  it('returns 20-byte buffer for SHA-1', () => {
    const buf = hashObjectBuffer('blob', Buffer.from('hi'), 'sha1');
    assert.equal(buf.length, HASH_BYTE_LEN.sha1);
  });

  it('returns 32-byte buffer for SHA-256', () => {
    const buf = hashObjectBuffer('blob', Buffer.from('hi'), 'sha256');
    assert.equal(buf.length, HASH_BYTE_LEN.sha256);
  });

  it('result matches hex-decoded oid from hashObject', () => {
    const content = Buffer.from('roundtrip');
    const hex = hashObject('blob', content, 'sha1');
    const raw = hashObjectBuffer('blob', content, 'sha1');
    assert.deepEqual(raw, Buffer.from(hex, 'hex'));
  });
});

describe('hexToBuffer / bufferToHex', () => {
  it('round-trips a SHA-1 OID', () => {
    const oid = 'b6fc4c620b67d95f953a5c1c1230aaab5db5a1b0';
    assert.equal(bufferToHex(hexToBuffer(oid)), oid);
  });
});

describe('algorithmFromOid', () => {
  it('detects sha1 for 40-char OID', () => {
    assert.equal(algorithmFromOid('b6fc4c620b67d95f953a5c1c1230aaab5db5a1b0'), 'sha1');
  });

  it('detects sha256 for 64-char OID', () => {
    const sha256Oid = 'a'.repeat(64);
    assert.equal(algorithmFromOid(sha256Oid), 'sha256');
  });

  it('throws for an unknown OID length', () => {
    assert.throws(() => algorithmFromOid('deadbeef'), /Invalid OID length/);
  });
});
