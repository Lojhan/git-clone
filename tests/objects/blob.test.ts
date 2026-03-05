import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { serializeBlob, deserializeBlob } from '../../src/objects/blob.js';

describe('blob serialization', () => {
  it('serializeBlob returns the raw bytes unchanged', () => {
    const content = Buffer.from('hello world');
    assert.deepEqual(serializeBlob(content), content);
  });

  it('deserializeBlob wraps content in a Blob', () => {
    const content = Buffer.from('binary\x00data');
    const blob = deserializeBlob(content);
    assert.equal(blob.type, 'blob');
    assert.deepEqual(blob.content, content);
  });

  it('round-trips binary content', () => {
    const content = Buffer.from([0x00, 0xff, 0x80, 0x7f]);
    const blob = deserializeBlob(serializeBlob(content));
    assert.deepEqual(blob.content, content);
  });
});
