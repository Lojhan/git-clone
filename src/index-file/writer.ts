import { createHash } from 'node:crypto';
import { HASH_BYTE_LEN } from '../hash/index.js';
import type { ParsedIndex, IndexEntry, CacheTreeEntry } from './entry.js';

const DIRC_SIGNATURE = Buffer.from('DIRC', 'ascii');

/**
 * Serialize a ParsedIndex back into its binary wire/file representation.
 *
 * Supports versions 2 and 3.
 * Entries are sorted in the required order before serialization.
 */
export function writeIndex(index: ParsedIndex): Buffer {
  const { version, algo, entries } = index;
  const hashLen = HASH_BYTE_LEN[algo];

  // Sort entries: by path (unsigned byte), then by stage
  const sorted = [...entries].sort((a, b) => {
    const pa = Buffer.from(a.path, 'utf8');
    const pb = Buffer.from(b.path, 'utf8');
    for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
      const d = (pa[i] ?? 0) - (pb[i] ?? 0);
      if (d !== 0) return d;
    }
    if (pa.length !== pb.length) return pa.length - pb.length;
    return a.stage - b.stage;
  });

  const parts: Buffer[] = [];

  // Header
  const header = Buffer.allocUnsafe(12);
  DIRC_SIGNATURE.copy(header, 0);
  header.writeUInt32BE(version, 4);
  header.writeUInt32BE(sorted.length, 8);
  parts.push(header);

  // Entries
  for (const entry of sorted) {
    parts.push(serializeEntry(entry, version, hashLen));
  }

  // Extensions
  if (index.cacheTree !== undefined) {
    const extData = serializeCacheTree(index.cacheTree);
    const extHeader = Buffer.allocUnsafe(8);
    Buffer.from('TREE', 'ascii').copy(extHeader, 0);
    extHeader.writeUInt32BE(extData.length, 4);
    parts.push(extHeader, extData);
  }

  if (index.resolveUndo !== undefined) {
    const extData = serializeReuc(index.resolveUndo, hashLen);
    const extHeader = Buffer.allocUnsafe(8);
    Buffer.from('REUC', 'ascii').copy(extHeader, 0);
    extHeader.writeUInt32BE(extData.length, 4);
    parts.push(extHeader, extData);
  }

  const content = Buffer.concat(parts);
  const checksum = createHash(algo === 'sha1' ? 'sha1' : 'sha256')
    .update(content)
    .digest() as Buffer;

  return Buffer.concat([content, checksum]);
}

function serializeEntry(entry: IndexEntry, version: 2 | 3 | 4, hashLen: number): Buffer {
  const pathBuf = Buffer.from(entry.path, 'utf8');
  const hasExtended = version >= 3 && (entry.skipWorktree || entry.intentToAdd);

  // Fixed-size part before the path
  const fixedSize =
    4 * 10 +        // 10 × uint32 stat fields
    hashLen +       // object hash
    2 +             // flags
    (hasExtended ? 2 : 0); // optional extended flags

  // Path + NUL + padding
  const prePathSize = fixedSize;
  const totalBeforePad = prePathSize + pathBuf.length + 1; // +1 for NUL
  const padded = Math.ceil(totalBeforePad / 8) * 8;
  const buf = Buffer.alloc(padded, 0);

  let off = 0;
  const w32 = (v: number) => { buf.writeUInt32BE(v, off); off += 4; };
  const w16 = (v: number) => { buf.writeUInt16BE(v, off); off += 2; };

  w32(entry.ctimeSec);
  w32(entry.ctimeNsec);
  w32(entry.mtimeSec);
  w32(entry.mtimeNsec);
  w32(entry.dev);
  w32(entry.ino);
  w32(entry.mode);
  w32(entry.uid);
  w32(entry.gid);
  w32(entry.size);

  Buffer.from(entry.oid, 'hex').copy(buf, off);
  off += hashLen;

  const nameLen = Math.min(entry.path.length, 0x0fff);
  const flagsVal =
    (entry.assumeValid ? 0x8000 : 0) |
    (hasExtended ? 0x4000 : 0) |
    ((entry.stage & 0x03) << 12) |
    nameLen;
  w16(flagsVal);

  if (hasExtended) {
    const extFlags =
      (entry.skipWorktree ? 0x4000 : 0) |
      (entry.intentToAdd  ? 0x2000 : 0);
    w16(extFlags);
  }

  pathBuf.copy(buf, off);
  // NUL terminator + padding are already zeroed by Buffer.alloc

  return buf;
}

function serializeCacheTree(entries: CacheTreeEntry[]): Buffer {
  const parts: Buffer[] = [];
  for (const e of entries) {
    const pathBuf = Buffer.from(e.path + '\0', 'utf8');
    const countStr =
      `${e.entryCount} ${e.subtreeCount}\n`;
    const countBuf = Buffer.from(countStr, 'ascii');
    parts.push(pathBuf, countBuf);
    if (e.entryCount >= 0 && e.oid) {
      parts.push(Buffer.from(e.oid, 'hex'));
    }
  }
  return Buffer.concat(parts);
}

function serializeReuc(
  entries: Array<{ path: string; modes: [number, number, number]; oids: [string, string, string] }>,
  hashLen: number,
): Buffer {
  const parts: Buffer[] = [];
  for (const e of entries) {
    parts.push(Buffer.from(e.path + '\0', 'utf8'));
    for (let s = 0; s < 3; s++) {
      const modeStr = (e.modes[s as 0|1|2] ?? 0).toString(8);
      parts.push(Buffer.from(modeStr + '\0', 'ascii'));
    }
    for (let s = 0; s < 3; s++) {
      if ((e.modes[s as 0|1|2] ?? 0) !== 0) {
        parts.push(Buffer.from(e.oids[s as 0|1|2] ?? '', 'hex'));
      }
    }
  }
  // hashLen is used for SHA-256 oids in REUC — already handled via oid hex length
  void hashLen;
  return Buffer.concat(parts);
}
