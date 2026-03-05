import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  encodePackObjectHeader,
  decodePackObjectHeader,
  encodeOfsOffset,
  decodeOfsOffset,
  encodeSizeVar,
  decodeSizeVar,
  compareBytes,
} from '../../src/utils/encode.js';

describe('encodePackObjectHeader / decodePackObjectHeader', () => {
  it('encodes and decodes a small blob header (type=3, size=12)', () => {
    const buf = encodePackObjectHeader(3, 12);
    // type=3 (011), size=12 (0x0c) → first byte = (3<<4)|(12&0x0f) = 0x3c, no continuation
    assert.equal(buf[0], 0x3c);
    assert.equal(buf.length, 1);
    const { type, size, bytesRead } = decodePackObjectHeader(buf, 0);
    assert.equal(type, 3);
    assert.equal(size, 12);
    assert.equal(bytesRead, 1);
  });

  it('encodes and decodes a size that requires continuation bytes', () => {
    // type=1 (commit), size=1000
    const buf = encodePackObjectHeader(1, 1000);
    const { type, size, bytesRead } = decodePackObjectHeader(buf, 0);
    assert.equal(type, 1);
    assert.equal(size, 1000);
    assert(bytesRead > 1);
  });

  it('round-trips for all types 1-7 with various sizes', () => {
    for (const type of [1, 2, 3, 4, 6, 7]) {
      for (const size of [0, 1, 15, 16, 127, 128, 255, 1000, 65535, 0xffffff]) {
        const buf = encodePackObjectHeader(type, size);
        const { type: t, size: s } = decodePackObjectHeader(buf, 0);
        assert.equal(t, type, `type mismatch for type=${type} size=${size}`);
        assert.equal(s, size, `size mismatch for type=${type} size=${size}`);
      }
    }
  });
});

describe('encodeOfsOffset / decodeOfsOffset', () => {
  it('round-trips small offset', () => {
    const buf = encodeOfsOffset(10);
    const { value, bytesRead } = decodeOfsOffset(buf, 0);
    assert.equal(value, 10);
    assert.equal(bytesRead, 1);
  });

  it('round-trips large offset requiring multiple bytes', () => {
    for (const v of [0, 1, 127, 128, 255, 1000, 0xffff, 0x1fffff]) {
      const buf = encodeOfsOffset(v);
      const { value } = decodeOfsOffset(buf, 0);
      assert.equal(value, v, `mismatch for offset=${v}`);
    }
  });
});

describe('encodeSizeVar / decodeSizeVar', () => {
  it('round-trips various sizes', () => {
    for (const n of [0, 1, 127, 128, 16383, 16384, 0xffffff]) {
      const buf = encodeSizeVar(n);
      const { value } = decodeSizeVar(buf, 0);
      assert.equal(value, n, `mismatch for n=${n}`);
    }
  });
});

describe('compareBytes', () => {
  it('returns 0 for identical buffers', () => {
    assert.equal(compareBytes(Buffer.from('abc'), Buffer.from('abc')), 0);
  });

  it('compares by unsigned byte value', () => {
    assert(compareBytes(Buffer.from([0x7f]), Buffer.from([0x80])) < 0);
    assert(compareBytes(Buffer.from([0x80]), Buffer.from([0x7f])) > 0);
  });

  it('shorter buffer is less if it is a prefix of the longer', () => {
    assert(compareBytes(Buffer.from('ab'), Buffer.from('abc')) < 0);
  });
});
