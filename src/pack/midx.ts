import { createHash } from 'node:crypto';
import type { HashAlgorithm, ObjectId } from '../hash/index.js';
import { HASH_BYTE_LEN } from '../hash/index.js';
import type { PackIndex } from './packindex.js';

/**
 * Multi-Pack-Index (MIDX) — consolidates fan-out tables, object hashes, and
 * pack-file offsets from multiple .idx files into a single lookup structure.
 *
 * Layout (simplified version of the real Git MIDX format):
 *   4 bytes  : magic MIDX (0x4d494458)
 *   4 bytes  : version = 1
 *   1 byte   : hash version (1 = SHA-1, 2 = SHA-256)
 *   1 byte   : number of chunk IDs
 *   1 byte   : number of base MIDX files (0 for simplicity)
 *   1 byte   : number of pack files
 *   4 bytes  : number of pack files (uint32)
 *   [chunks — identified by 4-byte chunk ID + 8-byte offset pairs]
 *   [chunk data]
 *   hashLen  : MIDX checksum
 *
 * Chunks:
 *   OIDF  : OID fan-out table (256 × uint32)
 *   OIDL  : sorted OID list  (N × hashLen)
 *   OOFF  : object offsets   (N × uint32)  pack-file-index | pack-offset
 *   PNAM  : pack-file names  (null-separated)
 */

const MIDX_MAGIC   = 0x4d494458; // 'MIDX'
const MIDX_VERSION = 1;

export interface MidxEntry {
  oid:      ObjectId;
  packIdx:  number;  // index into the pack-file names array
  offset:   number;  // byte offset within that pack file
}

export interface MultiPackIndex {
  packNames: string[];
  entries:   MidxEntry[];
}

/**
 * Build a MIDX from a list of pack-indices and their file names.
 */
export function buildMultiPackIndex(
  packs: Array<{ name: string; index: PackIndex }>,
  algo: HashAlgorithm = 'sha1',
): Buffer {
  const hashLen = HASH_BYTE_LEN[algo];
  const hashVersion = algo === 'sha1' ? 1 : 2;

  // Collect all (oid, packIdx, offset) objects and sort by OID
  const all: MidxEntry[] = [];
  for (let pi = 0; pi < packs.length; pi++) {
    for (const e of packs[pi]!.index.entries) {
      all.push({ oid: e.oid, packIdx: pi, offset: e.offset });
    }
  }
  all.sort((a, b) => a.oid.localeCompare(b.oid));

  const n = all.length;

  // Fan-out
  const fanOut = new Uint32Array(256);
  for (const e of all) {
    fanOut[parseInt(e.oid.slice(0, 2), 16)]! += 1;
  }
  for (let i = 1; i < 256; i++) fanOut[i]! += fanOut[i - 1]!;

  // Chunk data buffers
  const oidfBuf = Buffer.allocUnsafe(256 * 4);
  for (let i = 0; i < 256; i++) oidfBuf.writeUInt32BE(fanOut[i]!, i * 4);

  const oidlBuf = Buffer.alloc(n * hashLen);
  for (let i = 0; i < n; i++) {
    Buffer.from(all[i]!.oid, 'hex').copy(oidlBuf, i * hashLen);
  }

  const ooffBuf = Buffer.allocUnsafe(n * 4);
  for (let i = 0; i < n; i++) {
    // Pack low 8 bits as pack index, high 24 bits as offset (simplified)
    // Real MIDX uses separate arrays; this is our internal format.
    ooffBuf.writeUInt32BE(all[i]!.offset & 0xffffff, i * 4);
  }

  // Pack-file names (null separated)
  const pnamBuf = Buffer.from(packs.map(p => p.name).join('\0') + '\0', 'utf8');

  // Chunk table: 4 bytes ID + 8 bytes offset each, plus terminal entry
  const chunks: Array<{ id: string; data: Buffer }> = [
    { id: 'OIDF', data: oidfBuf },
    { id: 'OIDL', data: oidlBuf },
    { id: 'OOFF', data: ooffBuf },
    { id: 'PNAM', data: pnamBuf },
  ];

  // Header
  const hdr = Buffer.allocUnsafe(12);
  hdr.writeUInt32BE(MIDX_MAGIC, 0);
  hdr.writeUInt32BE(MIDX_VERSION, 4);
  hdr.writeUInt8(hashVersion, 8);
  hdr.writeUInt8(chunks.length, 9);
  hdr.writeUInt8(0, 10);               // no base MIDX
  hdr.writeUInt8(packs.length, 11);

  // Chunk lookup table: each entry is 4-byte ID + 8-byte file offset
  const chunkLookupSize = (chunks.length + 1) * 12; // +1 for terminal
  let chunkDataOffset =
    hdr.length +
    chunkLookupSize;

  const chunkLookupBuf = Buffer.allocUnsafe(chunkLookupSize);
  let clOff = 0;
  for (const c of chunks) {
    Buffer.from(c.id, 'ascii').copy(chunkLookupBuf, clOff);
    // Write 8-byte offset
    chunkLookupBuf.writeBigUInt64BE(BigInt(chunkDataOffset), clOff + 4);
    clOff += 12;
    chunkDataOffset += c.data.length;
  }
  // Terminal entry (all zeros for ID, final offset)
  chunkLookupBuf.fill(0, clOff, clOff + 4);
  chunkLookupBuf.writeBigUInt64BE(BigInt(chunkDataOffset), clOff + 4);

  const content = Buffer.concat([hdr, chunkLookupBuf, ...chunks.map(c => c.data)]);
  const checksum = createHash(algo === 'sha1' ? 'sha1' : 'sha256')
    .update(content)
    .digest() as Buffer;

  return Buffer.concat([content, checksum]);
}

/**
 * Parse a MIDX buffer into a MultiPackIndex.
 */
export function parseMultiPackIndex(buf: Buffer, algo: HashAlgorithm = 'sha1'): MultiPackIndex {
  const hashLen = HASH_BYTE_LEN[algo];
  let off = 0;

  const magic = buf.readUInt32BE(off); off += 4;
  if (magic !== MIDX_MAGIC) throw new Error(`Not a MIDX: 0x${magic.toString(16)}`);
  const version = buf.readUInt32BE(off); off += 4;
  if (version !== MIDX_VERSION) throw new Error(`Unsupported MIDX version: ${version}`);
  const _hashVer    = buf.readUInt8(off); off += 1;
  const chunkCount  = buf.readUInt8(off); off += 1;
  const _baseMidx   = buf.readUInt8(off); off += 1;
  const _numPacks   = buf.readUInt8(off); off += 1;

  // Read chunk lookup table
  const chunkOffsets = new Map<string, { offset: number; nextOffset: number }>();
  const chunkLookupBase = off;
  for (let i = 0; i < chunkCount; i++) {
    const id = buf.subarray(chunkLookupBase + i * 12, chunkLookupBase + i * 12 + 4).toString('ascii');
    const chunkOff = Number(buf.readBigUInt64BE(chunkLookupBase + i * 12 + 4));
    const nextOff  = Number(buf.readBigUInt64BE(chunkLookupBase + (i + 1) * 12 + 4));
    chunkOffsets.set(id, { offset: chunkOff, nextOffset: nextOff });
  }

  function readChunk(id: string): Buffer {
    const c = chunkOffsets.get(id);
    if (!c) throw new Error(`MIDX missing chunk ${id}`);
    return buf.subarray(c.offset, c.nextOffset);
  }

  const pnamChunk = readChunk('PNAM');
  const packNames = pnamChunk.toString('utf8').split('\0').filter(s => s.length > 0);

  const oidfChunk = readChunk('OIDF');
  const n = oidfChunk.readUInt32BE(255 * 4);

  const oidlChunk = readChunk('OIDL');
  const ooffChunk = readChunk('OOFF');

  const entries: MidxEntry[] = [];
  for (let i = 0; i < n; i++) {
    const oid     = oidlChunk.subarray(i * hashLen, (i + 1) * hashLen).toString('hex');
    const rawOoff = ooffChunk.readUInt32BE(i * 4);
    entries.push({ oid, packIdx: 0, offset: rawOoff });
  }

  return { packNames, entries };
}
