import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildPackIndex, parsePackIndex, lookupOid } from '../../src/pack/packindex.js';
import type { PackEntry } from '../../src/pack/packfile.js';

function makeFakePack(hashLen: number): Buffer {
  // A minimal fake pack: just the trailing checksum bytes set to zeros.
  const pack = Buffer.alloc(hashLen + 12, 0);
  // Header: PACK + v2 + count=0
  pack.writeUInt32BE(0x5041434b, 0);
  pack.writeUInt32BE(2, 4);
  pack.writeUInt32BE(0, 8);
  return pack;
}

describe('buildPackIndex / parsePackIndex / lookupOid (SHA-1)', () => {
  const entries: PackEntry[] = [
    { oid: `aaaa${'0'.repeat(36)}`, type: 'blob', data: Buffer.from('a'), packOffset: 12 },
    { oid: `bbbb${'0'.repeat(36)}`, type: 'commit', data: Buffer.from('b'), packOffset: 200 },
    { oid: `cccc${'0'.repeat(36)}`, type: 'tree', data: Buffer.from('c'), packOffset: 5000 },
  ];

  const pack = makeFakePack(20);
  let idxBuf: Buffer;

  it('builds without throwing', () => {
    idxBuf = buildPackIndex(entries, pack, 'sha1');
    assert(idxBuf.length > 0);
  });

  it('parses and returns the correct entry count', () => {
    const idx = parsePackIndex(idxBuf, 'sha1');
    assert.equal(idx.entries.length, 3);
  });

  it('entries are sorted by OID', () => {
    const idx = parsePackIndex(idxBuf, 'sha1');
    const oids = idx.entries.map(e => e.oid);
    assert.deepEqual(oids, [...oids].sort());
  });

  it('lookupOid finds a known OID', () => {
    const idx = parsePackIndex(idxBuf, 'sha1');
    const off = lookupOid(idx, `bbbb${'0'.repeat(36)}`);
    assert.equal(off, 200);
  });

  it('lookupOid returns -1 for unknown OID', () => {
    const idx = parsePackIndex(idxBuf, 'sha1');
    assert.equal(lookupOid(idx, `dddd${'0'.repeat(36)}`), -1);
  });

  it('handles large offsets (≥ 2 GiB)', () => {
    const largeEntries: PackEntry[] = [
      { oid: 'a'.repeat(40), type: 'blob', data: Buffer.from('x'), packOffset: 0x80000001 },
    ];
    const idx = parsePackIndex(buildPackIndex(largeEntries, pack, 'sha1'), 'sha1');
    assert.equal(lookupOid(idx, 'a'.repeat(40)), 0x80000001);
  });

  it('throws on a tampered index checksum', () => {
    const tampered = Buffer.from(idxBuf);
    tampered[tampered.length - 1] ^= 0xff;
    assert.throws(() => parsePackIndex(tampered, 'sha1'), /checksum/);
  });
});
