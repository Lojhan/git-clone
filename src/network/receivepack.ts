import { encodePktLine, FLUSH_BUF } from './pktline.js';
import type { ObjectId } from '../hash/index.js';

/**
 * Capability flags for git-receive-pack.
 */
export const RECEIVE_PACK_CAPABILITIES = [
  'report-status',
  'report-status-v2',
  'side-band-64k',
  'ofs-delta',
  'delete-refs',
  'no-done',
  'push-options',
  'agent=git-clone/1.0',
] as const;

// ─── Client push request ────────────────────────────────────────────────────

export interface RefUpdate {
  /** OID before the update ("0000…0" for a new ref). */
  oldOid: ObjectId;
  /** OID after the update  ("0000…0" to delete the ref). */
  newOid: ObjectId;
  refName: string;
}

/**
 * Build the receive-pack update request that the push client sends:
 *   <old-oid> SP <new-oid> SP <refname> NUL <capabilities>  ← first ref
 *   <old-oid> SP <new-oid> SP <refname>                     ← subsequent
 *   flush
 */
export function buildPushRequest(
  updates: RefUpdate[],
  capabilities = RECEIVE_PACK_CAPABILITIES,
): Buffer {
  const parts: Buffer[] = [];
  let first = true;

  for (const u of updates) {
    let line = `${u.oldOid} ${u.newOid} ${u.refName}`;
    if (first) {
      line += `\0${capabilities.join(' ')}`;
      first = false;
    }
    parts.push(encodePktLine(`${line}\n`));
  }

  parts.push(FLUSH_BUF);
  return Buffer.concat(parts);
}

// ─── Server status report ────────────────────────────────────────────────────

export interface RefUpdateStatus {
  refName: string;
  ok:      boolean;
  /** Error message when ok === false. */
  message?: string;
}

export interface PushStatus {
  unpackOk:  boolean;
  unpackMsg?: string;
  refs:      RefUpdateStatus[];
}

/**
 * Parse the server's report-status response:
 *   unpack ok\n
 *   ok <refname>\n  |  ng <refname> <reason>\n
 *   flush
 */
export function parsePushStatus(buf: Buffer): PushStatus {
  const lines: string[] = [];
  let offset = 0;
  while (offset + 4 <= buf.length) {
    const lenHex = buf.subarray(offset, offset + 4).toString('ascii');
    const len = parseInt(lenHex, 16);
    if (Number.isNaN(len) || len === 0) { offset += 4; break; }
    const data = buf.subarray(offset + 4, offset + len).toString('utf8').trim();
    lines.push(data);
    offset += len;
  }

  let unpackOk = false;
  let unpackMsg: string | undefined;
  const refs: RefUpdateStatus[] = [];

  for (const line of lines) {
    if (line === 'unpack ok') {
      unpackOk = true;
    } else if (line.startsWith('unpack ')) {
      unpackMsg = line.slice(7);
    } else if (line.startsWith('ok ')) {
      refs.push({ refName: line.slice(3), ok: true });
    } else if (line.startsWith('ng ')) {
      const parts = line.slice(3).split(' ');
      const refName = parts[0] ?? '';
      const message = parts.slice(1).join(' ');
      refs.push({ refName, ok: false, message });
    }
  }

  return { unpackOk, ...(unpackMsg !== undefined ? { unpackMsg } : {}), refs };
}

/**
 * Build the server's report-status response.
 */
export function buildPushStatus(status: PushStatus): Buffer {
  const parts: Buffer[] = [];

  if (status.unpackOk) {
    parts.push(encodePktLine('unpack ok\n'));
  } else {
    parts.push(encodePktLine(`unpack ${status.unpackMsg ?? 'error'}\n`));
  }

  for (const r of status.refs) {
    if (r.ok) {
      parts.push(encodePktLine(`ok ${r.refName}\n`));
    } else {
      parts.push(encodePktLine(`ng ${r.refName} ${r.message ?? 'failed'}\n`));
    }
  }

  parts.push(FLUSH_BUF);
  return Buffer.concat(parts);
}

// ─── Parse push request ──────────────────────────────────────────────────────

/**
 * Parse the client's ref-update request from the push wire format.
 */
export function parsePushRequest(buf: Buffer): { updates: RefUpdate[]; capabilities: string[] } {
  const updates: RefUpdate[] = [];
  let capabilities: string[] = [];
  let offset = 0;
  let first = true;

  while (offset + 4 <= buf.length) {
    const lenHex = buf.subarray(offset, offset + 4).toString('ascii');
    const len = parseInt(lenHex, 16);
    if (Number.isNaN(len) || len === 0) break;
    const raw = buf.subarray(offset + 4, offset + len);
    offset += len;

    if (first) {
      const nulIdx = raw.indexOf(0x00);
      const refLine = nulIdx === -1 ? raw.toString('utf8').trim() : raw.subarray(0, nulIdx).toString('utf8').trim();
      if (nulIdx !== -1) {
        capabilities = raw.subarray(nulIdx + 1).toString('utf8').trim().split(' ');
      }
      const parts = refLine.split(' ');
      updates.push({ oldOid: parts[0]!, newOid: parts[1]!, refName: parts[2]! });
      first = false;
    } else {
      const parts = raw.toString('utf8').trim().split(' ');
      updates.push({ oldOid: parts[0]!, newOid: parts[1]!, refName: parts[2]! });
    }
  }

  return { updates, capabilities };
}
