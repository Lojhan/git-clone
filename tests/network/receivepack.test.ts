import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPushRequest,
  parsePushRequest,
  buildPushStatus,
  parsePushStatus,
} from '../../src/network/receivepack.js';

const OLD_OID = '0'.repeat(40);
const NEW_OID = 'a'.repeat(40);
const OLD_OID_2 = '1'.repeat(40);
const NEW_OID_2 = 'b'.repeat(40);

describe('buildPushRequest / parsePushRequest', () => {
  it('round-trips a single ref update', () => {
    const updates = [{ oldOid: OLD_OID, newOid: NEW_OID, refName: 'refs/heads/main' }];
    const buf = buildPushRequest(updates, []);
    const { updates: parsed } = parsePushRequest(buf);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0]!.refName, 'refs/heads/main');
    assert.equal(parsed[0]!.oldOid, OLD_OID);
    assert.equal(parsed[0]!.newOid, NEW_OID);
  });

  it('round-trips multiple ref updates', () => {
    const updates = [
      { oldOid: OLD_OID,   newOid: NEW_OID,   refName: 'refs/heads/main' },
      { oldOid: OLD_OID_2, newOid: NEW_OID_2,  refName: 'refs/heads/feature' },
    ];
    const buf = buildPushRequest(updates);
    const { updates: parsed } = parsePushRequest(buf);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[1]!.refName, 'refs/heads/feature');
  });

  it('embeds capabilities in the first ref update (NUL separated)', () => {
    const updates = [{ oldOid: OLD_OID, newOid: NEW_OID, refName: 'refs/heads/main' }];
    const buf = buildPushRequest(updates, ['report-status', 'ofs-delta']);
    const { capabilities } = parsePushRequest(buf);
    assert(capabilities.includes('report-status'));
    assert(capabilities.includes('ofs-delta'));
  });

  it('marks a new ref with all-zeros old OID', () => {
    const updates = [{ oldOid: '0'.repeat(40), newOid: NEW_OID, refName: 'refs/heads/new' }];
    const buf = buildPushRequest(updates, []);
    const { updates: parsed } = parsePushRequest(buf);
    assert.equal(parsed[0]!.oldOid, '0'.repeat(40));
  });
});

describe('buildPushStatus / parsePushStatus', () => {
  it('round-trips a successful push', () => {
    const status = {
      unpackOk: true,
      refs: [{ refName: 'refs/heads/main', ok: true }],
    };
    const buf = buildPushStatus(status);
    const parsed = parsePushStatus(buf);
    assert.equal(parsed.unpackOk, true);
    assert.equal(parsed.refs.length, 1);
    assert.equal(parsed.refs[0]!.ok, true);
    assert.equal(parsed.refs[0]!.refName, 'refs/heads/main');
  });

  it('round-trips a failed push with ng status', () => {
    const status = {
      unpackOk: true,
      refs: [
        { refName: 'refs/heads/main', ok: false, message: 'non-fast-forward' },
      ],
    };
    const buf = buildPushStatus(status);
    const parsed = parsePushStatus(buf);
    assert.equal(parsed.refs[0]!.ok, false);
    assert.equal(parsed.refs[0]!.message, 'non-fast-forward');
  });

  it('round-trips an unpack error', () => {
    const status = {
      unpackOk: false,
      unpackMsg: 'index-pack failed',
      refs: [],
    };
    const buf = buildPushStatus(status);
    const parsed = parsePushStatus(buf);
    assert.equal(parsed.unpackOk, false);
    assert.equal(parsed.unpackMsg, 'index-pack failed');
  });
});
