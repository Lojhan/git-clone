import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRefAdvertisement,
  buildFetchRequest,
  parseAckNak,
  buildAck,
  buildNak,
} from '../../src/network/uploadpack.js';
import { decodePktLines } from '../../src/network/pktline.js';

const OID_A = 'a'.repeat(40);
const OID_B = 'b'.repeat(40);
const OID_C = 'c'.repeat(40);

describe('buildRefAdvertisement', () => {
  it('generates a flush-terminated advertisement', () => {
    const refs = new Map([['refs/heads/main', OID_A]]);
    const buf = buildRefAdvertisement(refs);
    const { packets } = decodePktLines(buf);
    const last = packets[packets.length - 1]!;
    assert.equal(last.kind, 'control');
    if (last.kind === 'control') assert.equal(last.type, 'flush');
  });

  it('embeds capabilities in the first ref line (NUL-separated)', () => {
    const refs = new Map([['refs/heads/main', OID_A]]);
    const buf = buildRefAdvertisement(refs, ['ofs-delta', 'side-band-64k']);
    const { packets } = decodePktLines(buf);
    const first = packets[0]!;
    if (first.kind === 'data') {
      const raw = first.data.toString('utf8');
      assert(raw.includes('\0'), 'first ref must contain NUL separating capabilities');
      assert(raw.includes('ofs-delta'));
      assert(raw.includes('side-band-64k'));
    }
  });

  it('subsequent refs do NOT repeat capabilities', () => {
    const refs = new Map([
      ['refs/heads/main',    OID_A],
      ['refs/heads/feature', OID_B],
    ]);
    const buf = buildRefAdvertisement(refs);
    const { packets } = decodePktLines(buf);
    const dataPackets = packets.filter(p => p.kind === 'data');
    assert.equal(dataPackets.length, 2);
    if (dataPackets[1]!.kind === 'data') {
      assert(!dataPackets[1]!.data.toString().includes('\0'));
    }
  });
});

describe('buildFetchRequest', () => {
  it('produces want lines followed by flush', () => {
    const neg = { wants: [OID_A, OID_B], haves: [], done: true };
    const buf = buildFetchRequest(neg);
    const { packets } = decodePktLines(buf);
    const wantLines = packets
      .filter(p => p.kind === 'data')
      .map(p => (p as { kind: 'data'; data: Buffer }).data.toString('utf8'));
    assert(wantLines.some(l => l.includes(`want ${OID_A}`)));
    assert(wantLines.some(l => l.includes(`want ${OID_B}`)));
  });

  it('includes a done line when done=true', () => {
    const neg = { wants: [OID_A], haves: [OID_B], done: true };
    const buf = buildFetchRequest(neg);
    const { packets } = decodePktLines(buf);
    const lines = packets
      .filter(p => p.kind === 'data')
      .map(p => (p as { kind: 'data'; data: Buffer }).data.toString('utf8'));
    assert(lines.some(l => l.trim() === 'done'));
  });

  it('includes have lines', () => {
    const neg = { wants: [OID_A], haves: [OID_B, OID_C], done: false };
    const buf = buildFetchRequest(neg);
    const { packets } = decodePktLines(buf);
    const lines = packets
      .filter(p => p.kind === 'data')
      .map(p => (p as { kind: 'data'; data: Buffer }).data.toString('utf8'));
    assert(lines.some(l => l.includes(`have ${OID_B}`)));
    assert(lines.some(l => l.includes(`have ${OID_C}`)));
  });
});

describe('parseAckNak', () => {
  it('parses a single NAK', () => {
    const buf = decodePktLines(
      Buffer.concat([
        // Encode "NAK\n" pkt
        buildNak(),
      ]),
    );
    const parsed = parseAckNak(buildNak());
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0]!.type, 'nak');
  });

  it('parses an ACK with continue status', () => {
    const ackBuf = buildAck(OID_A, 'continue');
    const parsed = parseAckNak(ackBuf);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0]!.type, 'ack');
    assert.equal(parsed[0]!.oid, OID_A);
    assert.equal(parsed[0]!.status, 'continue');
  });
});
