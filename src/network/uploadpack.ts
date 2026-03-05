import {
  encodePktLine,
  encodePktLineList,
  decodePktLines,
  FLUSH_BUF,
  DELIM_BUF,
} from './pktline.js';
import type { ObjectId } from '../hash/index.js';

/**
 * Protocol v1 capability flags as advertised by git-upload-pack.
 */
export const UPLOAD_PACK_CAPABILITIES_V1 = [
  'multi_ack_detailed',
  'no-done',
  'side-band-64k',
  'thin-pack',
  'ofs-delta',
  'deepen-since',
  'deepen-not',
  'filter',
  'agent=git-clone/1.0',
] as const;

/**
 * Protocol v2 capabilities advertised by the server.
 */
export const UPLOAD_PACK_CAPABILITIES_V2 = {
  fetch:         [
    'shallow',
    'deepen-since',
    'deepen-not',
    'deepen-relative',
    'no-progress',
    'include-tag',
    'ofs-delta',
    'filter',
    'ref-in-want',
    'packfile-uris',
    'wait-for-done',
  ],
  'ls-refs':     ['unborn'],
  'server-option': [],
} as const;


type Capabilities = typeof UPLOAD_PACK_CAPABILITIES_V1[number];

// ─── Server-side: initial ref advertisement (v1) ────────────────────────────

/**
 * Build the initial ref advertisement buffer sent by git-upload-pack (v1).
 *
 * Format:
 *   <oid> SP <refname> NUL <capabilities> LF    ← first ref only
 *   <oid> SP <refname> LF                       ← subsequent refs
 *   flush-pkt
 */
export function buildRefAdvertisement(
  refs: Map<string, ObjectId>,
  capabilities: ReadonlyArray<Capabilities> = UPLOAD_PACK_CAPABILITIES_V1,
): Buffer {
  const sorted = [...refs.entries()].sort(([a], [b]) => a.localeCompare(b));
  const parts: Buffer[] = [];
  let first = true;

  for (const [ref, oid] of sorted) {
    let line: string;
    if (first) {
      line = `${oid} ${ref}\0${capabilities.join(' ')}\n`;
      first = false;
    } else {
      line = `${oid} ${ref}\n`;
    }
    parts.push(encodePktLine(line));
  }

  parts.push(FLUSH_BUF);
  return Buffer.concat(parts);
}

// ─── Client-side: want/have negotiation ─────────────────────────────────────

export interface FetchNegotiation {
  wants:   ObjectId[];
  haves:   ObjectId[];
  done:    boolean;
  depth?:  number;
}

/**
 * Encode the client's want/have negotiation lines.
 *
 *   want <oid> <caps>    ← first want includes capabilities
 *   want <oid>           ← subsequent wants
 *   flush
 *   have <oid>           ← repeated for each local commit
 *   done / flush
 */
export function buildFetchRequest(neg: FetchNegotiation, capabilities: Capabilities[] = []): Buffer {
  const parts: Buffer[] = [];
  let first = true;
  for (const oid of neg.wants) {
    let line = `want ${oid}`;
    if (first && capabilities.length > 0) {
      line += ` ${capabilities.join(' ')}`;
    }
    first = false;
    parts.push(encodePktLine(`${line}\n`));
  }
  if (neg.depth !== undefined) {
    parts.push(encodePktLine(`deepen ${neg.depth}\n`));
  }
  parts.push(FLUSH_BUF);

  for (const oid of neg.haves) {
    parts.push(encodePktLine(`have ${oid}\n`));
  }

  if (neg.done) {
    parts.push(encodePktLine('done\n'));
  } else {
    parts.push(FLUSH_BUF);
  }

  return Buffer.concat(parts);
}

// ─── Server-side: ACK / NAK ─────────────────────────────────────────────────

export type AckStatus = 'continue' | 'common' | 'ready' | 'nak';

export interface AckResult {
  type: 'ack' | 'nak';
  oid?: ObjectId;
  status?: AckStatus;
}

/**
 * Parse ACK/NAK lines from the server response.
 */
export function parseAckNak(buf: Buffer): AckResult[] {
  const { packets } = decodePktLines(buf);
  const results: AckResult[] = [];

  for (const pkt of packets) {
    if (pkt.kind !== 'data') continue;
    const line = pkt.data.toString('utf8').trim();
    if (line === 'NAK') {
      results.push({ type: 'nak' });
    } else if (line.startsWith('ACK ')) {
      const parts = line.split(' ');
      const oid = parts[1]!;
      const status = (parts[2] ?? 'common') as AckStatus;
      results.push({ type: 'ack', oid, status });
    }
  }
  return results;
}

/**
 * Build an ACK line from the server.
 */
export function buildAck(oid: ObjectId, status: AckStatus): Buffer {
  return encodePktLine(`ACK ${oid} ${status}\n`);
}

/** Build a NAK line. */
export function buildNak(): Buffer {
  return encodePktLine('NAK\n');
}
