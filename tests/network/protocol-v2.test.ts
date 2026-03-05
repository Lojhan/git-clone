import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCapabilityAdvertisement,
  buildLsRefsCommand,
  parseLsRefsResponse,
  buildFetchCommandV2,
  parseFetchResponseV2,
} from '../../src/network/protocol-v2.js';
import { decodePktLines, encodePktLine, FLUSH_BUF, DELIM_BUF } from '../../src/network/pktline.js';

const OID_A = 'a'.repeat(40);
const OID_B = 'b'.repeat(40);

describe('buildCapabilityAdvertisement', () => {
  it('starts with "version 2"', () => {
    const buf = buildCapabilityAdvertisement([]);
    const { packets } = decodePktLines(buf);
    const lines = packets
      .filter(p => p.kind === 'data')
      .map(p => (p as { kind: 'data'; data: Buffer }).data.toString('utf8').trim());
    assert(lines[0] === 'version 2', 'first line must be "version 2"');
  });

  it('ends with a flush packet', () => {
    const buf = buildCapabilityAdvertisement([]);
    const { packets } = decodePktLines(buf);
    const last = packets[packets.length - 1]!;
    assert.equal(last.kind, 'control');
    if (last.kind === 'control') assert.equal(last.type, 'flush');
  });

  it('includes advertised capability names', () => {
    const caps = [{ name: 'fetch', values: [] }, { name: 'ls-refs', values: [] }];
    const buf = buildCapabilityAdvertisement(caps);
    const { packets } = decodePktLines(buf);
    const lines = packets
      .filter(p => p.kind === 'data')
      .map(p => (p as { kind: 'data'; data: Buffer }).data.toString('utf8').trim());
    assert(lines.some(l => l === 'fetch' || l.startsWith('fetch=')));
    assert(lines.some(l => l === 'ls-refs' || l.startsWith('ls-refs=')));
  });

  it('includes agent string when provided', () => {
    const buf = buildCapabilityAdvertisement([], 'git/2.40.0');
    const { packets } = decodePktLines(buf);
    const lines = packets
      .filter(p => p.kind === 'data')
      .map(p => (p as { kind: 'data'; data: Buffer }).data.toString('utf8').trim());
    assert(lines.some(l => l.includes('agent=git/2.40.0')));
  });
});

describe('buildLsRefsCommand', () => {
  it('starts with command=ls-refs pkt-line', () => {
    const buf = buildLsRefsCommand({ prefixes: [], symrefs: false, peel: false });
    const { packets } = decodePktLines(buf);
    const first = packets[0]!;
    if (first.kind === 'data') {
      assert(first.data.toString().trim() === 'command=ls-refs');
    }
  });

  it('has a delim packet after the command header', () => {
    const buf = buildLsRefsCommand({ prefixes: [], symrefs: false, peel: false });
    const { packets } = decodePktLines(buf);
    const delimIdx = packets.findIndex(
      p => p.kind === 'control' && (p as { kind: 'control'; type: string }).type === 'delim',
    );
    assert(delimIdx >= 0, 'should contain a delim packet');
  });

  it('includes ref-prefix lines when prefixes are specified', () => {
    const buf = buildLsRefsCommand({ prefixes: ['refs/heads/'], symrefs: false, peel: false });
    const { packets } = decodePktLines(buf);
    const lines = packets
      .filter(p => p.kind === 'data')
      .map(p => (p as { kind: 'data'; data: Buffer }).data.toString('utf8').trim());
    assert(lines.some(l => l === 'ref-prefix refs/heads/'));
  });
});

describe('parseLsRefsResponse', () => {
  it('parses a list of ref entries', () => {
    // Build a fake ls-refs response
    const line1 = encodePktLine(`${OID_A} refs/heads/main\n`);
    const line2 = encodePktLine(`${OID_B} refs/heads/feature\n`);
    const buf = Buffer.concat([line1, line2, FLUSH_BUF]);
    const refs = parseLsRefsResponse(buf);
    assert.equal(refs.length, 2);
    assert.equal(refs[0]!.oid, OID_A);
    assert.equal(refs[0]!.refName, 'refs/heads/main');
    assert.equal(refs[1]!.oid, OID_B);
  });

  it('parses symref-target attribute', () => {
    const line = encodePktLine(
      `${OID_A} HEAD symref-target:refs/heads/main\n`,
    );
    const buf = Buffer.concat([line, FLUSH_BUF]);
    const refs = parseLsRefsResponse(buf);
    assert.equal(refs[0]!.symref, 'refs/heads/main');
  });

  it('parses peeled attribute', () => {
    const line = encodePktLine(
      `${OID_A} refs/tags/v1.0 peeled:${OID_B}\n`,
    );
    const buf = Buffer.concat([line, FLUSH_BUF]);
    const refs = parseLsRefsResponse(buf);
    assert.equal(refs[0]!.peeledOid, OID_B);
  });
});

describe('buildFetchCommandV2 / parseFetchResponseV2', () => {
  it('buildFetchCommandV2 starts with command=fetch', () => {
    const buf = buildFetchCommandV2({ wants: [OID_A], haves: [], done: true });
    const { packets } = decodePktLines(buf);
    const first = packets[0]!;
    if (first.kind === 'data') {
      assert(first.data.toString().trim() === 'command=fetch');
    }
  });

  it('parseFetchResponseV2 returns packfile section data', () => {
    // Build a fake fetch response
    const packSection = Buffer.concat([
      encodePktLine('packfile\n'),
      // side-band byte 0x01 + fake data
      encodePktLine(Buffer.concat([Buffer.from([0x01]), Buffer.from('PACK')])),
      FLUSH_BUF,
    ]);
    const result = parseFetchResponseV2(packSection);
    assert(result.packfileData.length > 0);
  });
});
