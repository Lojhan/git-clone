import { encodePktLine, FLUSH_BUF, DELIM_BUF, decodePktLines } from './pktline.js';
import type { ObjectId } from '../hash/index.js';

/**
 * Git Smart Transfer Protocol v2 state machine.
 *
 * When a client connects with version=2 in the headers, the server sends a
 * capability advertisement and then enters a command-loop where the client
 * can invoke individual commands (ls-refs, fetch, server-option) separated
 * by delim-pkts.
 *
 * Reference: https://git-scm.com/docs/protocol-v2
 */

// ─── Server capability advertisement ─────────────────────────────────────────

export interface Capability {
  name:   string;
  values: string[];
}

/**
 * Build the initial server hello for protocol v2.
 *
 * Packet format:
 *   git-proto-request version=2\n
 *   capability=<name>[=<value>]     ← one per pkt-line
 *   flush
 */
export function buildCapabilityAdvertisement(
  capabilities: Capability[],
  agentVersion = 'git-clone/1.0',
): Buffer {
  const parts: Buffer[] = [];

  // Server must send "version 2" first
  parts.push(encodePktLine('version 2\n'));

  // Capabilities
  parts.push(encodePktLine(`agent=${agentVersion}\n`));

  for (const cap of capabilities) {
    if (cap.values.length === 0) {
      parts.push(encodePktLine(`${cap.name}\n`));
    } else {
      for (const v of cap.values) {
        parts.push(encodePktLine(`${cap.name}=${v}\n`));
      }
    }
  }

  parts.push(FLUSH_BUF);
  return Buffer.concat(parts);
}

// ─── ls-refs command ─────────────────────────────────────────────────────────

export interface LsRefsRequest {
  symrefs?:   boolean;
  peel?:      boolean;
  /** Filter to only refs matching these prefixes. */
  prefixes?:  string[];
  unborn?:    boolean;
}

/**
 * Build a ls-refs command packet.
 *
 *   command=ls-refs\n
 *   delim
 *   [arg-line …]
 *   flush
 */
export function buildLsRefsCommand(req: LsRefsRequest = {}): Buffer {
  const parts: Buffer[] = [];
  parts.push(encodePktLine('command=ls-refs\n'));
  parts.push(DELIM_BUF);

  if (req.symrefs)  parts.push(encodePktLine('symrefs\n'));
  if (req.peel)     parts.push(encodePktLine('peel\n'));
  if (req.unborn)   parts.push(encodePktLine('unborn\n'));
  for (const p of req.prefixes ?? []) {
    parts.push(encodePktLine(`ref-prefix ${p}\n`));
  }

  parts.push(FLUSH_BUF);
  return Buffer.concat(parts);
}

export interface LsRefsEntry {
  oid:          ObjectId;
  refName:      string;
  symref?:      string;
  /** Peeled tag OID */
  peeledOid?:   ObjectId;
}

/**
 * Parse the server's response to a ls-refs command.
 */
export function parseLsRefsResponse(buf: Buffer): LsRefsEntry[] {
  const { packets } = decodePktLines(buf);
  const result: LsRefsEntry[] = [];

  for (const pkt of packets) {
    if (pkt.kind !== 'data') continue;
    const line = pkt.data.toString('utf8').trim();
    const parts = line.split(' ');
    const oid = parts[0]!;
    const refName = parts[1]!;
    const attrs = parts.slice(2);

    const entry: LsRefsEntry = { oid, refName };
    for (const attr of attrs) {
      if (attr.startsWith('symref-target:')) {
        entry.symref = attr.slice(14);
      } else if (attr.startsWith('peeled:')) {
        entry.peeledOid = attr.slice(7);
      }
    }
    result.push(entry);
  }

  return result;
}

// ─── fetch command (v2) ──────────────────────────────────────────────────────

export interface FetchCommandV2 {
  wants:        ObjectId[];
  haves:        ObjectId[];
  done?:        boolean;
  noProgress?:  boolean;
  includeTag?:  boolean;
  filter?:      string;
  depth?:       number;
}

/**
 * Build a v2 fetch command packet.
 *
 *   command=fetch\n
 *   delim
 *   [want/have/done/filter lines …]
 *   flush
 */
export function buildFetchCommandV2(cmd: FetchCommandV2): Buffer {
  const parts: Buffer[] = [];
  parts.push(encodePktLine('command=fetch\n'));
  parts.push(DELIM_BUF);

  if (cmd.noProgress)  parts.push(encodePktLine('no-progress\n'));
  if (cmd.includeTag)  parts.push(encodePktLine('include-tag\n'));

  for (const oid of cmd.wants) {
    parts.push(encodePktLine(`want ${oid}\n`));
  }
  for (const oid of cmd.haves) {
    parts.push(encodePktLine(`have ${oid}\n`));
  }

  if (cmd.depth !== undefined) {
    parts.push(encodePktLine(`deepen ${cmd.depth}\n`));
  }
  if (cmd.filter !== undefined) {
    parts.push(encodePktLine(`filter ${cmd.filter}\n`));
  }
  if (cmd.done) {
    parts.push(encodePktLine('done\n'));
  }

  parts.push(FLUSH_BUF);
  return Buffer.concat(parts);
}

/**
 * Parse the server's fetch response sections.
 *
 * A v2 fetch response is divided into sections by delim-pkts:
 *   Section "acknowledgments": ACK/NAK for haves
 *   Section "packfile":        side-band-64k packed data
 */
export interface FetchResponseV2 {
  acknowledgments: Array<{ oid: ObjectId; status: 'ack' | 'nak' }>;
  /** Raw multiplexed packfile data sections (not yet demuxed). */
  packfileData: Buffer[];
  ready: boolean;
}

export function parseFetchResponseV2(buf: Buffer): FetchResponseV2 {
  const { packets } = decodePktLines(buf);
  const result: FetchResponseV2 = { acknowledgments: [], packfileData: [], ready: false };
  let section: 'acknowledgments' | 'packfile' | null = null;

  for (const pkt of packets) {
    if (pkt.kind === 'control') {
      if (pkt.type === 'delim') {
        section = section === 'acknowledgments' ? 'packfile' : 'acknowledgments';
      }
      continue;
    }

    const line = pkt.data.toString('utf8').trim();

    if (line === 'acknowledgments') { section = 'acknowledgments'; continue; }
    if (line === 'packfile')        { section = 'packfile';        continue; }

    if (section === 'acknowledgments') {
      if (line === 'ready')                  { result.ready = true; continue; }
      if (line.startsWith('ACK '))           { result.acknowledgments.push({ oid: line.slice(4), status: 'ack' }); }
      else if (line === 'NAK')               { result.acknowledgments.push({ oid: '', status: 'nak' }); }
    } else if (section === 'packfile') {
      result.packfileData.push(pkt.data);
    }
  }

  return result;
}
