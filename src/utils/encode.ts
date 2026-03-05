/**
 * Variable-length integer encoding used in Git packfile object headers.
 *
 * First byte layout: [MSB][type:3][size_nibble:4]
 *   - type  : 3-bit object type (commit=1, tree=2, blob=3, tag=4,
 *              ofs_delta=6, ref_delta=7)
 *   - size  : first 4 bits of uncompressed size
 * Subsequent bytes: [MSB][7-bit size chunk]
 *   MSB = 1 → more bytes follow; MSB = 0 → last byte.
 */
export function encodePackObjectHeader(type: number, size: number): Buffer {
  const bytes: number[] = [];
  let first = (type << 4) | (size & 0x0f);
  size >>>= 4;
  if (size > 0) first |= 0x80;
  bytes.push(first);
  while (size > 0) {
    let b = size & 0x7f;
    size >>>= 7;
    if (size > 0) b |= 0x80;
    bytes.push(b);
  }
  return Buffer.from(bytes);
}

export function decodePackObjectHeader(
  buf: Buffer,
  offset: number,
): { type: number; size: number; bytesRead: number } {
  let b = buf[offset] ?? 0;
  const type = (b >> 4) & 0x07;
  let size = b & 0x0f;
  let shift = 4;
  let bytesRead = 1;
  while (b & 0x80) {
    b = buf[offset + bytesRead] ?? 0;
    size |= (b & 0x7f) << shift;
    shift += 7;
    bytesRead++;
  }
  return { type, size, bytesRead };
}

/**
 * OFS_DELTA negative-offset encoding.
 * Each byte contributes 7 bits. Continuation bytes encode `(value+1)` shifted
 * left by 7 to allow offset 0 to be represented unambiguously.
 */
export function encodeOfsOffset(offset: number): Buffer {
  const bytes: number[] = [];
  bytes.push(offset & 0x7f);
  offset >>>= 7;
  while (offset > 0) {
    bytes.unshift(((--offset) & 0x7f) | 0x80);
    offset >>>= 7;
  }
  return Buffer.from(bytes);
}

export function decodeOfsOffset(
  buf: Buffer,
  offset: number,
): { value: number; bytesRead: number } {
  let b = buf[offset] ?? 0;
  let value = b & 0x7f;
  let bytesRead = 1;
  while (b & 0x80) {
    b = buf[offset + bytesRead] ?? 0;
    value = ((value + 1) << 7) | (b & 0x7f);
    bytesRead++;
  }
  return { value, bytesRead };
}

/**
 * Simple variable-length size encoding (7 bits per byte, MSB continuation).
 * Used in the delta instruction stream header for base/target sizes.
 */
export function encodeSizeVar(n: number): Buffer {
  const bytes: number[] = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n > 0) b |= 0x80;
    bytes.push(b);
  } while (n > 0);
  return Buffer.from(bytes);
}

export function decodeSizeVar(
  buf: Buffer,
  offset: number,
): { value: number; bytesRead: number } {
  let value = 0;
  let shift = 0;
  let bytesRead = 0;
  let b: number;
  do {
    b = buf[offset + bytesRead] ?? 0;
    value |= (b & 0x7f) << shift;
    shift += 7;
    bytesRead++;
  } while (b & 0x80);
  return { value, bytesRead };
}

/** Read a big-endian uint32 from buffer at offset. */
export function readBE32(buf: Buffer, offset: number): number {
  return buf.readUInt32BE(offset);
}

/** Read a big-endian uint64 as bigint. */
export function readBE64(buf: Buffer, offset: number): bigint {
  return buf.readBigUInt64BE(offset);
}

/** Write a big-endian uint32 into buffer at offset. */
export function writeBE32(buf: Buffer, value: number, offset: number): void {
  buf.writeUInt32BE(value, offset);
}

/** Read a little-endian uint32 from buffer at offset. */
export function readLE32(buf: Buffer, offset: number): number {
  return buf.readUInt32LE(offset);
}

/** Unsigned byte comparison for two buffers (used in sort routines). */
export function compareBytes(a: Buffer, b: Buffer): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
}
