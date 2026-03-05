import { createHash } from 'node:crypto';
import type { HashAlgorithm } from '../hash/index.js';
import { HASH_BYTE_LEN } from '../hash/index.js';
import type {
  ParsedIndex,
  IndexEntry,
  IndexStage,
  CacheTreeEntry,
  ResolveUndoEntry,
} from './entry.js';

const DIRC_SIGNATURE = 0x44495243; // 'DIRC'

/**
 * Parse the binary .git/index file into a ParsedIndex.
 *
 * Supports index versions 2, 3, and 4.
 */
export function parseIndex(buf: Buffer, algo: HashAlgorithm = 'sha1'): ParsedIndex {
  const hashLen = HASH_BYTE_LEN[algo];

  // ── Header signature (checked first, cheapest) ────────────────────────────
  let offset = 0;
  const sig = buf.readUInt32BE(offset); offset += 4;
  if (sig !== DIRC_SIGNATURE) {
    throw new Error(`Not a DIRC file (signature 0x${sig.toString(16)})`);
  }

  // ── Verify checksum ───────────────────────────────────────────────────────
  const storedChecksum = buf.subarray(buf.length - hashLen).toString('hex');
  const computed = createHash(algo === 'sha1' ? 'sha1' : 'sha256')
    .update(buf.subarray(0, buf.length - hashLen))
    .digest('hex');
  if (storedChecksum !== computed) {
    throw new Error(
      `Index checksum mismatch: stored=${storedChecksum}, computed=${computed}`,
    );
  }

  // ── Continue header parsing ───────────────────────────────────────────────
  // (sig already read above)
  const version = buf.readUInt32BE(offset) as 2 | 3 | 4; offset += 4;
  if (version < 2 || version > 4) {
    throw new Error(`Unsupported index version: ${version}`);
  }
  const entryCount = buf.readUInt32BE(offset); offset += 4;

  // ── Entries ───────────────────────────────────────────────────────────────
  const entries: IndexEntry[] = [];
  let prevPath = '';

  for (let i = 0; i < entryCount; i++) {
    const entryStart = offset;

    const ctimeSec  = buf.readUInt32BE(offset); offset += 4;
    const ctimeNsec = buf.readUInt32BE(offset); offset += 4;
    const mtimeSec  = buf.readUInt32BE(offset); offset += 4;
    const mtimeNsec = buf.readUInt32BE(offset); offset += 4;
    const dev       = buf.readUInt32BE(offset); offset += 4;
    const ino       = buf.readUInt32BE(offset); offset += 4;
    const mode      = buf.readUInt32BE(offset); offset += 4;
    const uid       = buf.readUInt32BE(offset); offset += 4;
    const gid       = buf.readUInt32BE(offset); offset += 4;
    const size      = buf.readUInt32BE(offset); offset += 4;

    const oid = buf.subarray(offset, offset + hashLen).toString('hex');
    offset += hashLen;

    const flags        = buf.readUInt16BE(offset); offset += 2;
    const assumeValid  = !!(flags & 0x8000);
    const extended     = !!(flags & 0x4000);
    const stage        = ((flags >> 12) & 0x03) as IndexStage;

    let skipWorktree: boolean | undefined;
    let intentToAdd: boolean | undefined;

    if (version >= 3 && extended) {
      const extFlags = buf.readUInt16BE(offset); offset += 2;
      skipWorktree = !!(extFlags & 0x4000);
      intentToAdd  = !!(extFlags & 0x2000);
    }

    let path: string;
    if (version === 4) {
      // Prefix-compressed path: first byte is length to strip from prev path
      const stripLen = buf.readUInt8(offset); offset += 1;
      const nulIdx   = buf.indexOf(0x00, offset);
      const suffix   = buf.subarray(offset, nulIdx).toString('utf8');
      path       = prevPath.slice(0, prevPath.length - stripLen) + suffix;
      offset     = nulIdx + 1;
    } else {
      // NUL-terminated, then padded to 8-byte boundary
      const nulIdx = buf.indexOf(0x00, offset);
      path         = buf.subarray(offset, nulIdx).toString('utf8');
      offset       = nulIdx + 1;
      // Pad to 8-byte boundary from the entry start
      //   total used = (offset - entryStart) which must be a multiple of 8
      const used = offset - entryStart;
      const padded = Math.ceil(used / 8) * 8;
      offset = entryStart + padded;
    }

    prevPath = path;

    const entry: IndexEntry = {
      ctimeSec, ctimeNsec, mtimeSec, mtimeNsec,
      dev, ino, mode, uid, gid, size,
      oid, assumeValid, stage, path,
    };

    if (skipWorktree !== undefined) entry.skipWorktree = skipWorktree;
    if (intentToAdd  !== undefined) entry.intentToAdd  = intentToAdd;

    entries.push(entry);
  }

  // ── Extensions ────────────────────────────────────────────────────────────
  let cacheTree: CacheTreeEntry[] | undefined;
  let resolveUndo: ResolveUndoEntry[] | undefined;

  while (offset < buf.length - hashLen) {
    const extSig  = buf.subarray(offset, offset + 4).toString('ascii'); offset += 4;
    const extSize = buf.readUInt32BE(offset); offset += 4;
    const extData = buf.subarray(offset, offset + extSize); offset += extSize;

    const firstByte = extSig.charCodeAt(0);
    const mandatory = firstByte >= 0x41 && firstByte <= 0x5a; // uppercase A-Z = optional

    if (extSig === 'TREE') {
      cacheTree = parseCacheTreeExtension(extData);
    } else if (extSig === 'REUC') {
      resolveUndo = parseReucExtension(extData, hashLen);
    } else if (mandatory) {
      throw new Error(`Unknown mandatory index extension: ${extSig}`);
    }
    // Optional unknown extensions are silently skipped
  }

  return { version, algo, entries, cacheTree, resolveUndo };
}

function parseCacheTreeExtension(data: Buffer): CacheTreeEntry[] {
  const entries: CacheTreeEntry[] = [];
  let i = 0;
  while (i < data.length) {
    const nul1 = data.indexOf(0x00, i);
    if (nul1 === -1) break;
    const path = data.subarray(i, nul1).toString('utf8');
    i = nul1 + 1;

    const nl = data.indexOf(0x0a, i); // '\n'
    if (nl === -1) break;
    const countsStr = data.subarray(i, nl).toString('ascii');
    i = nl + 1;

    const parts = countsStr.split(' ');
    const entryCount  = parseInt(parts[0] ?? '-1', 10);
    const subtreeCount = parseInt(parts[1] ?? '0', 10);

    let oid: string | undefined;
    if (entryCount >= 0) {
      // 20-byte SHA-1 hash follows
      oid = data.subarray(i, i + 20).toString('hex');
      i += 20;
    }

    entries.push({ path, entryCount, subtreeCount, ...(oid ? { oid } : {}) });
  }
  return entries;
}

function parseReucExtension(data: Buffer, hashLen: number): ResolveUndoEntry[] {
  const entries: ResolveUndoEntry[] = [];
  let i = 0;
  while (i < data.length) {
    const nul = data.indexOf(0x00, i);
    if (nul === -1) break;
    const path = data.subarray(i, nul).toString('utf8');
    i = nul + 1;

    const modes: [number, number, number] = [0, 0, 0];
    for (let s = 0; s < 3; s++) {
      const modeNul = data.indexOf(0x00, i);
      const modeStr = data.subarray(i, modeNul).toString('ascii');
      modes[s as 0 | 1 | 2] = parseInt(modeStr, 8);
      i = modeNul + 1;
    }

    const oids: [string, string, string] = ['', '', ''];
    for (let s = 0; s < 3; s++) {
      if (modes[s as 0 | 1 | 2] !== 0) {
        oids[s as 0 | 1 | 2] = data.subarray(i, i + hashLen).toString('hex');
        i += hashLen;
      }
    }

    entries.push({ path, modes, oids });
  }
  return entries;
}
