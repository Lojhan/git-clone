/**
 * pkt-line framing (used by all Git Smart Transfer Protocol variants).
 *
 * Every packet starts with a 4-byte lowercase hex length that includes the
 * 4 bytes of the length header itself.
 *
 * Special control packets:
 *   "0000" → flush-pkt          (end of a message block)
 *   "0001" → delim-pkt          (protocol v2: section separator)
 *   "0002" → response-end-pkt   (protocol v2: stateless HTTP)
 *
 * Maximum payload: 65516 bytes (total packet length ≤ 65520).
 */

export const MAX_PAYLOAD = 65516;
export const MAX_PACKET  = 65520;

/** The three control packet types understood by the protocol. */
export const FLUSH_PKT         = '0000';
export const DELIM_PKT         = '0001';
export const RESPONSE_END_PKT  = '0002';

export type PktLineControlType = 'flush' | 'delim' | 'response-end';

export type PktLine =
  | { kind: 'data';    data: Buffer }
  | { kind: 'control'; type: PktLineControlType };

// ─── Encode ─────────────────────────────────────────────────────────────────

/**
 * Encode a single data payload as a pkt-line Buffer.
 * The caller is responsible for not exceeding MAX_PAYLOAD.
 */
export function encodePktLine(data: Buffer | string): Buffer {
  const payload = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
  if (payload.length > MAX_PAYLOAD) {
    throw new Error(
      `pkt-line payload too large: ${payload.length} > ${MAX_PAYLOAD}`,
    );
  }
  const totalLen = payload.length + 4; // 4 = length of the hex header
  const header = totalLen.toString(16).padStart(4, '0');
  return Buffer.concat([Buffer.from(header, 'ascii'), payload]);
}

/** Encode a flush packet. */
export const FLUSH_BUF        = Buffer.from(FLUSH_PKT, 'ascii');
/** Encode a delimiter packet. */
export const DELIM_BUF        = Buffer.from(DELIM_PKT, 'ascii');
/** Encode a response-end packet. */
export const RESPONSE_END_BUF = Buffer.from(RESPONSE_END_PKT, 'ascii');

/**
 * Encode multiple payloads terminated by a flush packet.
 */
export function encodePktLineList(payloads: Array<Buffer | string>): Buffer {
  const parts = payloads.map(p => encodePktLine(p));
  parts.push(FLUSH_BUF);
  return Buffer.concat(parts);
}

// ─── Decode ─────────────────────────────────────────────────────────────────

export interface DecodeResult {
  packets: PktLine[];
  /** Bytes consumed from the input buffer. */
  bytesConsumed: number;
}

/**
 * Decode all complete pkt-line packets from a Buffer.
 * Stops when there is insufficient data for the next packet header.
 */
export function decodePktLines(buf: Buffer): DecodeResult {
  const packets: PktLine[] = [];
  let offset = 0;

  while (offset + 4 <= buf.length) {
    const lenHex = buf.subarray(offset, offset + 4).toString('ascii');
    const totalLen = parseInt(lenHex, 16);

    if (isNaN(totalLen)) {
      throw new Error(`Invalid pkt-line length: "${lenHex}"`);
    }

    // Control packets
    if (totalLen === 0) {
      packets.push({ kind: 'control', type: 'flush' });
      offset += 4;
      continue;
    }
    if (totalLen === 1) {
      packets.push({ kind: 'control', type: 'delim' });
      offset += 4;
      continue;
    }
    if (totalLen === 2) {
      packets.push({ kind: 'control', type: 'response-end' });
      offset += 4;
      continue;
    }

    if (totalLen > MAX_PACKET) {
      throw new Error(`pkt-line exceeds maximum length: ${totalLen}`);
    }

    if (offset + totalLen > buf.length) {
      // Incomplete packet — stop here (caller should buffer more data)
      break;
    }

    const data = buf.subarray(offset + 4, offset + totalLen);
    packets.push({ kind: 'data', data: Buffer.from(data) });
    offset += totalLen;
  }

  return { packets, bytesConsumed: offset };
}

/**
 * Decode a single pkt-line from the beginning of `buf`.
 * Returns the packet and the number of bytes consumed (0 if incomplete).
 */
export function decodeSinglePktLine(buf: Buffer): { packet: PktLine | null; bytesConsumed: number } {
  if (buf.length < 4) return { packet: null, bytesConsumed: 0 };
  const result = decodePktLines(buf.subarray(0, Math.min(buf.length, MAX_PACKET + 4)));
  if (result.packets.length === 0) return { packet: null, bytesConsumed: 0 };
  return {
    packet: result.packets[0]!,
    bytesConsumed: result.bytesConsumed > 0
      ? buf.subarray(0, result.bytesConsumed).length
      : 0,
  };
}

// ─── Side-band-64k ───────────────────────────────────────────────────────────

export type SideBandChannel = 1 | 2 | 3;

/**
 * Wrap data in a side-band-64k packet.
 *   channel 1: binary pack data
 *   channel 2: progress messages (→ stderr)
 *   channel 3: error messages
 */
export function encodeSideBand(channel: SideBandChannel, data: Buffer): Buffer {
  const payload = Buffer.allocUnsafe(1 + data.length);
  payload[0] = channel;
  data.copy(payload, 1);
  return encodePktLine(payload);
}

/**
 * Extract the channel byte and payload from a side-band-64k data packet.
 */
export function decodeSideBand(pkt: Buffer): { channel: SideBandChannel; data: Buffer } {
  if (pkt.length < 1) throw new Error('Empty side-band packet');
  const channel = pkt[0] as SideBandChannel;
  if (channel < 1 || channel > 3) throw new Error(`Invalid side-band channel: ${channel}`);
  return { channel, data: pkt.subarray(1) };
}
