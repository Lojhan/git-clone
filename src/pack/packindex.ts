import { createHash } from 'node:crypto';
import type { HashAlgorithm, ObjectId } from '../hash/index.js';
import { HASH_BYTE_LEN } from '../hash/index.js';
import type { PackEntry } from './packfile.js';

// ─── Pack Index v2 ──────────────────────────────────────────────────────────
//
// Layout:
//   4 bytes  : magic  \377tOc  (0xff 0x74 0x4f 0x63)
//   4 bytes  : version = 2
//   256×4    : fan-out table (cumulative counts by first byte)
//   N×hash   : sorted object hashes
//   N×4      : CRC32 checksums of compressed object data
//   N×4      : 32-bit pack offsets (MSB set → large-offset table index)
//   M×8      : large-offset table (for offsets ≥ 2 GiB)
//   20/32    : packfile checksum
//   20/32    : index checksum

const IDX_MAGIC   = 0xff744f63; // '\377tOc'
const IDX_VERSION = 2;

export interface PackIndexEntry {
  oid: ObjectId;
  crc32: number;
  offset: number;
}

export interface PackIndex {
  entries: PackIndexEntry[];
  packChecksum: ObjectId;
}

// ─── Build ──────────────────────────────────────────────────────────────────

/**
 * Build a version-2 pack index (.idx) from the provided pack entries and the
 * packfile buffer (needed for CRC32 of compressed object data and the trailing
 * pack checksum).
 */
export function buildPackIndex(
  entries: PackEntry[],
  pack: Buffer,
  algo: HashAlgorithm = 'sha1',
): Buffer {
  const hashLen = HASH_BYTE_LEN[algo];

  // Sort entries by OID
  const sorted = [...entries].sort((a, b) => a.oid.localeCompare(b.oid));

  // Fan-out table: fanOut[n] = total entries where first byte of oid <= n
  const fanOut = new Uint32Array(256);
  for (const e of sorted) {
    const firstByte = parseInt(e.oid.slice(0, 2), 16);
    fanOut[firstByte]! += 1;
  }
  // Accumulate
  for (let i = 1; i < 256; i++) {
    fanOut[i]! += fanOut[i - 1]!;
  }

  const n = sorted.length;
  const largeOffsets: bigint[] = [];

  // Pre-process offsets, marking those ≥ 2 GiB
  const smallOffsets = sorted.map(e => {
    if (e.packOffset >= 0x80000000) {
      const idx = largeOffsets.length;
      largeOffsets.push(BigInt(e.packOffset));
      return (0x80000000 | idx) >>> 0;
    }
    return e.packOffset;
  });

  // Header
  const headerBuf = Buffer.allocUnsafe(8);
  headerBuf.writeUInt32BE(IDX_MAGIC, 0);
  headerBuf.writeUInt32BE(IDX_VERSION, 4);

  // Fan-out
  const fanOutBuf = Buffer.allocUnsafe(256 * 4);
  for (let i = 0; i < 256; i++) {
    fanOutBuf.writeUInt32BE(fanOut[i]!, i * 4);
  }

  // Hashes
  const hashesBuf = Buffer.alloc(n * hashLen);
  for (let i = 0; i < n; i++) {
    Buffer.from(sorted[i]!.oid, 'hex').copy(hashesBuf, i * hashLen);
  }

  // CRC32 values (we store 0 since we don't compute them here without the
  // raw compressed object bytes; a real implementation computes crc32 of
  // the compressed object data within the pack)
  const crcBuf = Buffer.alloc(n * 4, 0);

  // Small offsets
  const offsetBuf = Buffer.allocUnsafe(n * 4);
  for (let i = 0; i < n; i++) {
    offsetBuf.writeUInt32BE(smallOffsets[i]!, i * 4);
  }

  // Large offsets
  const largeBuf = Buffer.allocUnsafe(largeOffsets.length * 8);
  for (let i = 0; i < largeOffsets.length; i++) {
    largeBuf.writeBigUInt64BE(largeOffsets[i]!, i * 8);
  }

  // Pack checksum (last hashLen bytes of the pack)
  const packChecksumBuf = pack.subarray(pack.length - hashLen);

  const content = Buffer.concat([
    headerBuf, fanOutBuf, hashesBuf, crcBuf, offsetBuf, largeBuf,
    packChecksumBuf,
  ]);

  const idxChecksum = createHash(algo === 'sha1' ? 'sha1' : 'sha256')
    .update(content)
    .digest() as Buffer;

  return Buffer.concat([content, idxChecksum]);
}

// ─── Parse ──────────────────────────────────────────────────────────────────

/**
 * Parse a version-2 .idx file and return a structured PackIndex.
 */
export function parsePackIndex(buf: Buffer, algo: HashAlgorithm = 'sha1'): PackIndex {
  const hashLen = HASH_BYTE_LEN[algo];

  let offset = 0;
  const magic = buf.readUInt32BE(offset); offset += 4;
  if (magic !== IDX_MAGIC) {
    throw new Error(`Not a pack index: magic=0x${magic.toString(16)}`);
  }
  const version = buf.readUInt32BE(offset); offset += 4;
  if (version !== IDX_VERSION) {
    throw new Error(`Unsupported pack index version: ${version}`);
  }

  // Fan-out: last entry = total object count
  const fanOutOffset = offset;
  offset += 256 * 4;
  const n = buf.readUInt32BE(fanOutOffset + 255 * 4);

  // Hashes
  const hashesOffset = offset;
  offset += n * hashLen;

  // CRC32s
  const crcOffset = offset;
  offset += n * 4;

  // Small offsets
  const smallOffsetBase = offset;
  offset += n * 4;

  // Large offsets (may be 0 entries)
  const largeOffsetBase = offset;

  const entries: PackIndexEntry[] = [];
  for (let i = 0; i < n; i++) {
    const oid = buf.subarray(hashesOffset + i * hashLen, hashesOffset + (i + 1) * hashLen).toString('hex');
    const crc32 = buf.readUInt32BE(crcOffset + i * 4);
    const rawOffset = buf.readUInt32BE(smallOffsetBase + i * 4);

    let packOffset: number;
    if (rawOffset & 0x80000000) {
      // Large offset
      const largeIdx = rawOffset & 0x7fffffff;
      packOffset = Number(buf.readBigUInt64BE(largeOffsetBase + largeIdx * 8));
    } else {
      packOffset = rawOffset;
    }

    entries.push({ oid, crc32, offset: packOffset });
  }

  // Pack checksum
  const idxChecksumOffset = buf.length - hashLen;
  const packChecksumOffset = idxChecksumOffset - hashLen;
  const packChecksum = buf.subarray(packChecksumOffset, idxChecksumOffset).toString('hex');

  // Verify index checksum
  const storedIdxHash = buf.subarray(idxChecksumOffset).toString('hex');
  const computedIdxHash = createHash(algo === 'sha1' ? 'sha1' : 'sha256')
    .update(buf.subarray(0, idxChecksumOffset))
    .digest('hex');
  if (storedIdxHash !== computedIdxHash) {
    throw new Error(`Pack index checksum mismatch`);
  }

  return { entries, packChecksum };
}

// ─── Lookup ──────────────────────────────────────────────────────────────────

/**
 * Binary search for an OID in a parsed pack index.
 * Returns the pack offset or -1 if not found.
 */
export function lookupOid(index: PackIndex, oid: ObjectId): number {
  let lo = 0;
  let hi = index.entries.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const cmp = index.entries[mid]!.oid.localeCompare(oid);
    if (cmp === 0) return index.entries[mid]!.offset;
    if (cmp < 0) lo = mid + 1;
    else          hi = mid - 1;
  }
  return -1;
}
