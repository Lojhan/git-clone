import { mkdir, writeFile, readFile, readdir, access } from 'node:fs/promises';
import { join } from 'node:path';
import { constants } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { hashObject, buildHeader } from '../hash/index.js';
import type { HashAlgorithm, ObjectId } from '../hash/index.js';
import { zlibDeflate, zlibInflate } from '../utils/zlib.js';
import { decodePackObjectHeader, decodeOfsOffset } from '../utils/encode.js';
import type { GitObjectType, GitObject } from './types.js';
import { PACK_CODE_TYPE } from './types.js';
import { deserializeBlob, serializeBlob } from './blob.js';
import { deserializeTree, serializeTree } from './tree.js';
import { deserializeCommit, serializeCommit } from './commit.js';
import { deserializeTag, serializeTag } from './tag.js';
import type { Commit, AnnotatedTag, TreeEntry } from './types.js';
import { parsePackIndex, lookupOid } from '../pack/packindex.js';
import { applyDelta } from '../pack/delta.js';

export type { GitObject, GitObjectType };

/**
 * The content-addressable object database stored under `.git/objects/`.
 *
 * Layout:
 *   <repo>/.git/objects/<2-hex>/<38-hex>   (loose objects)
 *   <repo>/.git/objects/pack/              (packfiles — managed by PackDatabase)
 *   <repo>/.git/objects/info/              (for dumb HTTP protocol)
 */
export class ObjectDatabase {
  constructor(
    /** Absolute path to the `.git/objects` directory. */
    private readonly objectsDir: string,
    readonly algo: HashAlgorithm = 'sha1',
  ) {}

  /** Compute the filesystem path for a loose object. */
  loosePath(oid: ObjectId): string {
    return join(this.objectsDir, oid.slice(0, 2), oid.slice(2));
  }

  /** Check if a loose object file exists. */
  async hasLoose(oid: ObjectId): Promise<boolean> {
    try {
      await access(this.loosePath(oid), constants.F_OK);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Write an object to the loose store if it does not already exist.
   * Returns the OID.
   */
  async writeObject(type: GitObjectType, content: Buffer): Promise<ObjectId> {
    const oid = hashObject(type, content, this.algo);
    if (await this.hasLoose(oid)) return oid; // idempotent

    const header = buildHeader(type, content.length);
    const payload = Buffer.concat([header, content]);
    const compressed = await zlibDeflate(payload);

    const path = this.loosePath(oid);
    await mkdir(join(this.objectsDir, oid.slice(0, 2)), { recursive: true });
    await writeFile(path, compressed, { flag: 'wx' }); // wx = fail if exists (another writer)
    return oid;
  }

  /**
   * Write a blob from raw file bytes.
   */
  async writeBlob(content: Buffer): Promise<ObjectId> {
    return this.writeObject('blob', serializeBlob(content));
  }

  /**
   * Write a tree from a list of TreeEntry (will be sorted automatically).
   */
  async writeTree(entries: TreeEntry[]): Promise<ObjectId> {
    const payload = serializeTree(entries, this.algo);
    return this.writeObject('tree', payload);
  }

  /**
   * Write a commit object.
   */
  async writeCommit(commit: Omit<Commit, 'type'>): Promise<ObjectId> {
    const payload = serializeCommit({ type: 'commit', ...commit });
    return this.writeObject('commit', payload);
  }

  /**
   * Write an annotated tag object.
   */
  async writeTag(tag: Omit<AnnotatedTag, 'type'>): Promise<ObjectId> {
    const payload = serializeTag({ type: 'tag', ...tag });
    return this.writeObject('tag', payload);
  }

  /**
   * Read and decompress a loose object, returning its type and raw content.
   * Falls back to pack file lookup if the loose object is not found.
   */
  async readRaw(oid: ObjectId): Promise<{ type: GitObjectType; content: Buffer }> {
    // 1. Try loose object first
    try {
      const path = this.loosePath(oid);
      const compressed = await readFile(path);
      const raw = await zlibInflate(compressed);
      return this.parseRawPayload(oid, raw);
    } catch {
      // Not a loose object — fall through to pack lookup
    }

    // 2. Search pack index files
    const packed = await this.readFromPack(oid);
    if (packed) return packed;

    throw new Error(`Object not found: ${oid}`);
  }

  private parseRawPayload(oid: ObjectId, raw: Buffer): { type: GitObjectType; content: Buffer } {
    const nulIdx = raw.indexOf(0x00);
    if (nulIdx === -1) throw new Error(`Malformed object ${oid}: missing NUL byte`);
    const headerStr = raw.subarray(0, nulIdx).toString('ascii');
    const spaceIdx = headerStr.indexOf(' ');
    if (spaceIdx === -1) throw new Error(`Malformed object header: ${headerStr}`);
    const type = headerStr.slice(0, spaceIdx) as GitObjectType;
    const size = parseInt(headerStr.slice(spaceIdx + 1), 10);
    const content = raw.subarray(nulIdx + 1);
    if (content.length !== size) {
      throw new Error(`Object ${oid} size mismatch: header says ${size}, got ${content.length}`);
    }
    return { type, content };
  }

  /** Read a single object from a pack file, following deltas recursively. */
  private async readFromPack(oid: ObjectId): Promise<{ type: GitObjectType; content: Buffer } | null> {
    const packDir = join(this.objectsDir, 'pack');
    let idxFiles: string[];
    try {
      const entries = await readdir(packDir);
      idxFiles = entries.filter(f => f.endsWith('.idx'));
    } catch {
      return null;
    }

    for (const idxFile of idxFiles) {
      const idxBuf = await readFile(join(packDir, idxFile));
      const index = parsePackIndex(idxBuf, this.algo);
      const packOffset = lookupOid(index, oid);
      if (packOffset < 0) continue;

      const packFile = idxFile.replace(/\.idx$/, '.pack');
      const pack = await readFile(join(packDir, packFile));
      return this.readPackObjectAt(pack, packOffset);
    }

    return null;
  }

  /**
   * Read and decompress a single object from a pack buffer at a given byte offset.
   *
   * Handles OFS_DELTA and REF_DELTA by recursing into the same pack or the
   * loose/pack database for REF_DELTA bases.
   */
  private async readPackObjectAt(
    pack: Buffer,
    objectOffset: number,
  ): Promise<{ type: GitObjectType; content: Buffer }> {
    let offset = objectOffset;
    const { type: typeCode, bytesRead: hdrBytes } = decodePackObjectHeader(pack, offset);
    offset += hdrBytes;

    const packType = PACK_CODE_TYPE[typeCode];
    if (!packType) throw new Error(`Unknown pack type code: ${typeCode}`);

    if (packType === 'ofs_delta') {
      const { value: negOffset, bytesRead: ofsBytes } = decodeOfsOffset(pack, offset);
      offset += ofsBytes;
      const baseOffset = objectOffset - negOffset;
      const delta = inflatePackData(pack, offset);
      const base = await this.readPackObjectAt(pack, baseOffset);
      return { type: base.type, content: applyDelta(base.content, delta) };
    }

    if (packType === 'ref_delta') {
      const hashLen = this.algo === 'sha1' ? 20 : 32;
      const baseOid = pack.subarray(offset, offset + hashLen).toString('hex');
      offset += hashLen;
      const delta = inflatePackData(pack, offset);
      const base = await this.readRaw(baseOid);
      return { type: base.type, content: applyDelta(base.content, delta) };
    }

    const content = inflatePackData(pack, offset);
    return { type: packType as GitObjectType, content };
  }

  /**
   * Read and deserialize a Git object into the appropriate typed interface.
   */
  async readObject(oid: ObjectId): Promise<GitObject> {
    const { type, content } = await this.readRaw(oid);
    switch (type) {
      case 'blob':   return deserializeBlob(content);
      case 'tree':   return deserializeTree(content, this.algo);
      case 'commit': return deserializeCommit(content);
      case 'tag':    return deserializeTag(content);
      default:
        throw new Error(`Unknown object type: ${type as string}`);
    }
  }

  /**
   * Return the type of an object without decoding its content (like `git cat-file -t`).
   */
  async typeOf(oid: ObjectId): Promise<GitObjectType> {
    const { type } = await this.readRaw(oid);
    return type;
  }

  /** Check whether an object exists (loose or packed). */
  async hasObject(oid: ObjectId): Promise<boolean> {
    if (await this.hasLoose(oid)) return true;
    const result = await this.readFromPack(oid);
    return result !== null;
  }
}

// ─── Module-level helpers ────────────────────────────────────────────────────

/**
 * Inflate a zlib-compressed block from a packfile at the given byte offset.
 *
 * Packfile objects use standard zlib wrapping (0x78 magic byte).
 * Node.js inflateSync accepts a buffer with trailing bytes beyond the
 * zlib stream end — it stops at Z_STREAM_END and ignores the rest.
 * If that fails we fall back to binary-search probing.
 */
function inflatePackData(pack: Buffer, offset: number): Buffer {
  const rest = pack.subarray(offset);
  try {
    return inflateSync(rest);
  } catch {
    return _inflateBinarySearch(rest);
  }
}

function _inflateBinarySearch(data: Buffer): Buffer {
  let lo = 6;           // minimum valid zlib stream
  let hi = data.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    try {
      inflateSync(data.subarray(0, mid));
      hi = mid;
    } catch {
      lo = mid + 1;
    }
  }
  return inflateSync(data.subarray(0, lo));
}
