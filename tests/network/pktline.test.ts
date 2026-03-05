import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  encodePktLine,
  encodePktLineList,
  decodePktLines,
  decodeSinglePktLine,
  encodeSideBand,
  decodeSideBand,
  FLUSH_BUF,
  DELIM_BUF,
  MAX_PAYLOAD,
} from '../../src/network/pktline.js';

describe('encodePktLine', () => {
  it('encodes a string payload with correct 4-char hex length prefix', () => {
    // "a\n" → total = 6 → "0006a\n"
    const buf = encodePktLine('a\n');
    assert.equal(buf.subarray(0, 4).toString('ascii'), '0006');
    assert.equal(buf.subarray(4).toString('utf8'), 'a\n');
  });

  it('encodes an empty payload (total = 4 → "0004")', () => {
    const buf = encodePktLine(Buffer.alloc(0));
    assert.equal(buf.toString('ascii').slice(0, 4), '0004');
    assert.equal(buf.length, 4);
  });

  it('encodes a binary payload', () => {
    const payload = Buffer.from([0x01, 0x02, 0x80, 0xff]);
    const buf = encodePktLine(payload);
    // total = 4 + 4 = 8 → "0008"
    assert.equal(buf.subarray(0, 4).toString('ascii'), '0008');
    assert.deepEqual(buf.subarray(4), payload);
  });

  it('throws if payload exceeds MAX_PAYLOAD', () => {
    const tooBig = Buffer.alloc(MAX_PAYLOAD + 1);
    assert.throws(() => encodePktLine(tooBig), /too large/);
  });
});

describe('encodePktLineList', () => {
  it('concatenates packets and appends a flush', () => {
    const buf = encodePktLineList(['hello\n', 'world\n']);
    const { packets } = decodePktLines(buf);
    // 2 data + 1 flush
    assert.equal(packets.length, 3);
    assert.equal(packets[0]!.kind, 'data');
    assert.equal(packets[1]!.kind, 'data');
    assert.equal(packets[2]!.kind, 'control');
    if (packets[2]!.kind === 'control') {
      assert.equal(packets[2]!.type, 'flush');
    }
  });
});

describe('decodePktLines', () => {
  it('decodes a flush packet', () => {
    const { packets } = decodePktLines(FLUSH_BUF);
    assert.equal(packets.length, 1);
    assert.equal(packets[0]!.kind, 'control');
    if (packets[0]!.kind === 'control') assert.equal(packets[0]!.type, 'flush');
  });

  it('decodes a delim packet', () => {
    const { packets } = decodePktLines(DELIM_BUF);
    assert.equal(packets.length, 1);
    assert.equal(packets[0]!.kind, 'control');
    if (packets[0]!.kind === 'control') assert.equal(packets[0]!.type, 'delim');
  });

  it('round-trips a list of string packets', () => {
    const payloads = ['ref: refs/heads/main\n', 'capabilities\n', '1234\n'];
    const encoded = encodePktLineList(payloads);
    const { packets } = decodePktLines(encoded);
    const dataPackets = packets.filter(p => p.kind === 'data');
    assert.equal(dataPackets.length, payloads.length);
    for (let i = 0; i < payloads.length; i++) {
      if (dataPackets[i]!.kind === 'data') {
        assert.equal(dataPackets[i]!.data.toString('utf8'), payloads[i]);
      }
    }
  });

  it('stops decoding on an incomplete packet', () => {
    const buf = encodePktLine('hello\n');
    // Truncate by 2 bytes
    const truncated = buf.subarray(0, buf.length - 2);
    const { packets, bytesConsumed } = decodePktLines(truncated);
    assert.equal(packets.length, 0);
    assert.equal(bytesConsumed, 0);
  });

  it('throws on an invalid length hex string', () => {
    const invalid = Buffer.from('zzzzhello');
    assert.throws(() => decodePktLines(invalid), /Invalid pkt-line length/);
  });

  it('handles mixed data + control packets', () => {
    const buf = Buffer.concat([
      encodePktLine('data\n'),
      FLUSH_BUF,
      encodePktLine('more\n'),
    ]);
    const { packets } = decodePktLines(buf);
    assert.equal(packets.length, 3);
    assert.equal(packets[1]!.kind, 'control');
  });
});

describe('side-band-64k', () => {
  it('encodes and decodes channel 1 (pack data)', () => {
    const data = Buffer.from('pack binary data');
    const pkt = encodeSideBand(1, data);
    // Decode the pkt-line to extract the payload
    const { packets } = decodePktLines(pkt);
    assert.equal(packets[0]!.kind, 'data');
    if (packets[0]!.kind === 'data') {
      const { channel, data: decoded } = decodeSideBand(packets[0]!.data);
      assert.equal(channel, 1);
      assert.deepEqual(decoded, data);
    }
  });

  it('encodes channel 2 (progress)', () => {
    const pkt = encodeSideBand(2, Buffer.from('Compressing: 50%'));
    const { packets } = decodePktLines(pkt);
    if (packets[0]!.kind === 'data') {
      const { channel } = decodeSideBand(packets[0]!.data);
      assert.equal(channel, 2);
    }
  });

  it('encodes channel 3 (error)', () => {
    const pkt = encodeSideBand(3, Buffer.from('error: repository not found'));
    const { packets } = decodePktLines(pkt);
    if (packets[0]!.kind === 'data') {
      const { channel } = decodeSideBand(packets[0]!.data);
      assert.equal(channel, 3);
    }
  });

  it('throws on invalid channel byte', () => {
    assert.throws(() => decodeSideBand(Buffer.from([0x04, 0x01])), /Invalid side-band channel/);
  });
});
