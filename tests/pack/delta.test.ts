import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { applyDelta, buildDelta } from '../../src/pack/delta.js';

describe('applyDelta', () => {
  it('reconstructs a target that is purely INSERT instructions', () => {
    const base = Buffer.from('hello world');
    // Manually craft a delta: just insert "new content"
    const target = Buffer.from('new content');
    const delta = buildDelta(base, target);
    const result = applyDelta(base, delta);
    assert.deepEqual(result, target);
  });

  it('reconstructs a target using COPY from base', () => {
    const base   = Buffer.from('hello world, how are you?');
    const target = Buffer.from('hello world, we are fine!');
    const delta  = buildDelta(base, target);
    const result = applyDelta(base, delta);
    assert.deepEqual(result, target);
  });

  it('handles an empty base with full INSERT', () => {
    const base   = Buffer.alloc(0);
    const target = Buffer.from('brand new');
    const delta  = buildDelta(base, target);
    const result = applyDelta(base, delta);
    assert.deepEqual(result, target);
  });

  it('handles an empty target (deletion)', () => {
    const base   = Buffer.from('to be deleted');
    const target = Buffer.alloc(0);
    const delta  = buildDelta(base, target);
    const result = applyDelta(base, delta);
    assert.deepEqual(result, target);
  });

  it('round-trips large buffers', () => {
    const base   = Buffer.alloc(1024, 0x61);  // 1024 'a's
    const target = Buffer.alloc(1024, 0x62);  // 1024 'b's
    const delta  = buildDelta(base, target);
    const result = applyDelta(base, delta);
    assert.deepEqual(result, target);
  });

  it('round-trips a realistic code file diff', () => {
    const v1 = `function add(a, b) {\n  return a + b;\n}\n`;
    const v2 = `function add(a, b) {\n  // add two numbers\n  return a + b;\n}\n`;
    const base   = Buffer.from(v1, 'utf8');
    const target = Buffer.from(v2, 'utf8');
    const delta  = buildDelta(base, target);
    const result = applyDelta(base, delta);
    assert.equal(result.toString(), v2);
  });

  it('throws on invalid opcode 0x00 in delta stream', () => {
    // Manually construct a valid size-header then an invalid opcode
    const base   = Buffer.from('abc');
    const target = Buffer.from('def');
    const delta  = buildDelta(base, target);
    // Corrupt the first instruction byte after the two varint size headers
    let i = 0;
    // Skip two size varints
    while (delta[i]! & 0x80) i++;
    i++;
    while (delta[i]! & 0x80) i++;
    i++;
    // If there's an instruction, corrupt it to 0x00
    if (i < delta.length) {
      const tampered = Buffer.from(delta);
      tampered[i] = 0x00;
      assert.throws(() => applyDelta(base, tampered), /Invalid delta opcode/);
    }
  });
});
