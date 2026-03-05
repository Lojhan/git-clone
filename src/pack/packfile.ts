import { createHash } from 'node:crypto';
import { writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createInflate } from 'node:zlib';
import type { Inflate } from 'node:zlib';
import { zlibDeflate } from '../utils/zlib.js';
import {
  encodePackObjectHeader,
  decodePackObjectHeader,
  decodeOfsOffset,
} from '../utils/encode.js';
import { applyDelta } from './delta.js';
import type { GitObjectType } from '../objects/types.js';
import { PACK_TYPE_CODE, PACK_CODE_TYPE } from '../objects/types.js';
import type { HashAlgorithm, ObjectId } from '../hash/index.js';
import { HASH_BYTE_LEN } from '../hash/index.js';

// ─── Types ──────────────────────────────────────────────────────────────────

export interface PackObject {
  type: GitObjectType;
  data: Buffer;
  /** Offset of this object within the .pack file. */
  offset: number;
}

export interface PackEntry {
  type: GitObjectType;
  data: Buffer;
  oid: ObjectId;
  /** Offset of this object within the .pack file. */
  packOffset: number;
}

// ─── Constants ──────────────────────────────────────────────────────────────

const PACK_SIGNATURE = 0x5041434b; // 'PACK'
const PACK_VERSION   = 2;

// ─── Write ──────────────────────────────────────────────────────────────────

/**
 * Serialize a list of objects into a valid packfile Buffer.
 * Objects are stored undeltified in this implementation.
 * Returns both the pack data and a parallel array of per-object byte offsets.
 */
export async function buildPackfile(
  objects: Array<{ type: GitObjectType; data: Buffer }>,
  algo: HashAlgorithm = 'sha1',
): Promise<{ pack: Buffer; offsets: number[] }> {
  const hashLen = HASH_BYTE_LEN[algo];
  const parts: Buffer[] = [];
  const offsets: number[] = [];

  // Header: PACK + version + count
  const header = Buffer.allocUnsafe(12);
  header.writeUInt32BE(PACK_SIGNATURE, 0);
  header.writeUInt32BE(PACK_VERSION, 4);
  header.writeUInt32BE(objects.length, 8);
  parts.push(header);

  let currentOffset = 12;

  for (const obj of objects) {
    offsets.push(currentOffset);
    const typeCode = PACK_TYPE_CODE[obj.type] ?? 3;
    const objHeader = encodePackObjectHeader(typeCode, obj.data.length);
    const compressed = await zlibDeflate(obj.data);
    parts.push(objHeader, compressed);
    currentOffset += objHeader.length + compressed.length;
  }

  const content = Buffer.concat(parts);
  const checksum = createHash(algo === 'sha1' ? 'sha1' : 'sha256')
    .update(content)
    .digest() as Buffer;

  return { pack: Buffer.concat([content, checksum]), offsets };
}

/**
 * Write a packfile to disk.
 */
export async function writePackfile(path: string, pack: Buffer): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, pack);
}

// ─── Read / Parse ────────────────────────────────────────────────────────────

/**
 * Parse all objects from a packfile Buffer.
 * Resolves OFS_DELTA and REF_DELTA by looking up previously resolved objects
 * and objects in the provided external resolver.
 */
export async function parsePackfile(
  pack: Buffer,
  algo: HashAlgorithm = 'sha1',
  externalResolver?: (oid: ObjectId) => Promise<{ type: GitObjectType; data: Buffer } | null>,
): Promise<PackEntry[]> {
  const hashLen = HASH_BYTE_LEN[algo];

  // Verify trailing checksum
  const storedHash = pack.subarray(pack.length - hashLen).toString('hex');
  const computed = createHash(algo === 'sha1' ? 'sha1' : 'sha256')
    .update(pack.subarray(0, pack.length - hashLen))
    .digest('hex');
  if (storedHash !== computed) {
    throw new Error(`Packfile checksum mismatch: ${storedHash} vs ${computed}`);
  }

  let offset = 0;

  // Header
  const sig = pack.readUInt32BE(offset); offset += 4;
  if (sig !== PACK_SIGNATURE) {
    throw new Error(`Not a PACK file: 0x${sig.toString(16)}`);
  }
  const version = pack.readUInt32BE(offset); offset += 4;
  if (version !== 2) throw new Error(`Unsupported packfile version: ${version}`);
  const count = pack.readUInt32BE(offset); offset += 4;

  const entries: PackEntry[] = [];
  // Map offset → resolved { type, data } for OFS_DELTA resolution
  const resolved = new Map<number, { type: GitObjectType; data: Buffer }>();

  for (let i = 0; i < count; i++) {
    const objectOffset = offset;
    const { type: typeCode, size, bytesRead: hdrBytes } = decodePackObjectHeader(pack, offset);
    offset += hdrBytes;

    const packType = PACK_CODE_TYPE[typeCode];
    if (!packType) throw new Error(`Unknown pack type code: ${typeCode}`);

    if (packType === 'ofs_delta') {
      // OFS_DELTA: offset is relative negative position from the current object start
      const { value: negOffset, bytesRead: ofsBytes } = decodeOfsOffset(pack, offset);
      offset += ofsBytes;
      const baseOffset = objectOffset - negOffset;

      const { data: deltaData, bytesConsumed } = await inflateFromPack(pack, offset);
      offset += bytesConsumed;

      const base = resolved.get(baseOffset);
      if (!base) throw new Error(`OFS_DELTA base at ${baseOffset} not yet resolved`);
      const data = applyDelta(base.data, deltaData);

      const entry = makeEntry(base.type, data, objectOffset, algo, hashLen);
      entries.push(entry);
      resolved.set(objectOffset, { type: base.type, data });

    } else if (packType === 'ref_delta') {
      // REF_DELTA: 20- or 32-byte base object OID
      const baseOid = pack.subarray(offset, offset + hashLen).toString('hex');
      offset += hashLen;

      const { data: deltaData, bytesConsumed } = await inflateFromPack(pack, offset);
      offset += bytesConsumed;

      // Look up base in already-parsed objects
      let base = entries.find(e => e.oid === baseOid);
      if (!base && externalResolver) {
        const ext = await externalResolver(baseOid);
        if (ext) {
          const { data, oid } = makeEntry(ext.type, ext.data, -1, algo, hashLen);
          base = { type: ext.type, data, oid, packOffset: -1 };
        }
      }
      if (!base) throw new Error(`REF_DELTA base ${baseOid} not found`);

      const data = applyDelta(base.data, deltaData);
      const entry = makeEntry(base.type, data, objectOffset, algo, hashLen);
      entries.push(entry);
      resolved.set(objectOffset, { type: base.type, data });

    } else {
      // Undeltified object
      const objType = packType as GitObjectType;
      const { data, bytesConsumed } = await inflateFromPack(pack, offset);
      offset += bytesConsumed;

      const entry = makeEntry(objType, data, objectOffset, algo, hashLen);
      entries.push(entry);
      resolved.set(objectOffset, { type: objType, data });
    }
  }

  return entries;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Inflate and return the exact compressed bytes consumed in a standard Git
 * packfile.  Standard Git packs contain raw zlib streams with no length prefix.
 *
 * We write the remaining pack buffer to Node's Inflate stream and read back
 * how many compressed bytes were consumed via inflate.bytesWritten, which
 * Node.js maps directly to zlib's internal strm.total_in counter.
 */
async function inflateFromPack(
  pack: Buffer,
  offset: number,
): Promise<{ data: Buffer; bytesConsumed: number }> {
  const rest = pack.subarray(offset);

  return new Promise((resolve, reject) => {
    const inf: Inflate = createInflate();
    const chunks: Buffer[] = [];

    inf.on('data', (chunk: Buffer) => chunks.push(chunk));
    inf.on('end', () => {
      resolve({
        data: Buffer.concat(chunks),
        // bytesWritten on Node's Inflate stream maps to C-level strm.total_in:
        // the exact number of compressed bytes the inflater consumed.
        bytesConsumed: inf.bytesWritten,
      });
    });
    inf.on('error', reject);

    inf.write(rest);
    inf.end();
  });
}

function makeEntry(
  type: GitObjectType,
  data: Buffer,
  packOffset: number,
  algo: HashAlgorithm,
  hashLen: number,
): PackEntry {
  const header = Buffer.from(`${type} ${data.length}\0`, 'ascii');
  const oid = createHash(algo === 'sha1' ? 'sha1' : 'sha256')
    .update(header)
    .update(data)
    .digest('hex');
  return { type, data, oid, packOffset };
}
