import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { serializeTag, deserializeTag } from '../../src/objects/tag.js';
import type { AnnotatedTag, Identity } from '../../src/objects/types.js';

const DUMMY_OID = '0'.repeat(40);

const TAGGER: Identity = {
  name: 'Release Bot',
  email: 'bot@example.com',
  timestamp: 1709600000,
  timezone: '+0000',
};

const BASE_TAG: AnnotatedTag = {
  type: 'tag',
  object: DUMMY_OID,
  objectType: 'commit',
  tag: 'v1.0.0',
  tagger: TAGGER,
  message: 'Release 1.0.0\n',
};

describe('serializeTag / deserializeTag', () => {
  it('round-trips a simple annotated tag', () => {
    const raw = serializeTag(BASE_TAG);
    const parsed = deserializeTag(raw);
    assert.equal(parsed.type, 'tag');
    assert.equal(parsed.object, DUMMY_OID);
    assert.equal(parsed.objectType, 'commit');
    assert.equal(parsed.tag, 'v1.0.0');
    assert.deepEqual(parsed.tagger, TAGGER);
    assert.equal(parsed.message, 'Release 1.0.0\n');
  });

  it('round-trips a tag pointing to a tree object', () => {
    const tag: AnnotatedTag = { ...BASE_TAG, objectType: 'tree' };
    const parsed = deserializeTag(serializeTag(tag));
    assert.equal(parsed.objectType, 'tree');
  });

  it('round-trips a tag with a GPG signature', () => {
    const sig = '-----BEGIN PGP SIGNATURE-----\ndata\n-----END PGP SIGNATURE-----';
    const tag: AnnotatedTag = { ...BASE_TAG, gpgSig: sig };
    const parsed = deserializeTag(serializeTag(tag));
    assert.equal(parsed.gpgSig, sig);
  });

  it('round-trips a multiline tag message', () => {
    const tag: AnnotatedTag = { ...BASE_TAG, message: 'Line 1\nLine 2\nLine 3\n' };
    const parsed = deserializeTag(serializeTag(tag));
    assert.equal(parsed.message, 'Line 1\nLine 2\nLine 3\n');
  });

  it('throws on a tag missing the object header', () => {
    assert.throws(
      () => deserializeTag(Buffer.from('type commit\ntag v1\ntagger A <a@b.com> 1 +0000\n\nmsg')),
      /missing object header/,
    );
  });

  it('throws on a tag missing the tag header', () => {
    assert.throws(
      () => deserializeTag(Buffer.from(`object ${DUMMY_OID}\ntype commit\ntagger A <a@b.com> 1 +0000\n\nmsg`)),
      /missing tag header/,
    );
  });
});
