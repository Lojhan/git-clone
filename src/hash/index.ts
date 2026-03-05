import { createHash } from 'node:crypto';

/** The two supported hash algorithms. */
export type HashAlgorithm = 'sha1' | 'sha256';

/** Hex-encoded object identifier. 40 chars for SHA-1, 64 chars for SHA-256. */
export type ObjectId = string;

/** Raw binary hash buffer. 20 bytes for SHA-1, 32 bytes for SHA-256. */
export type ObjectIdBuffer = Buffer;

/** Byte length of each algorithm's raw digest. */
export const HASH_BYTE_LEN: Record<HashAlgorithm, number> = {
  sha1: 20,
  sha256: 32,
};

/**
 * Compute the raw cryptographic hash of a payload.
 * Git constructs the payload as: `<type> <size>\0<content>`.
 */
export function hashObject(
  type: string,
  content: Buffer,
  algo: HashAlgorithm = 'sha1',
): ObjectId {
  const header = buildHeader(type, content.length);
  const h = createHash(algo === 'sha1' ? 'sha1' : 'sha256');
  h.update(header);
  h.update(content);
  return h.digest('hex');
}

/**
 * Same as hashObject but returns the raw 20- or 32-byte Buffer.
 */
export function hashObjectBuffer(
  type: string,
  content: Buffer,
  algo: HashAlgorithm = 'sha1',
): ObjectIdBuffer {
  const header = buildHeader(type, content.length);
  const h = createHash(algo === 'sha1' ? 'sha1' : 'sha256');
  h.update(header);
  h.update(content);
  return h.digest() as Buffer;
}

/**
 * Compute a hash directly over raw bytes — used when re-verifying stored
 * object payloads (header already included in the raw bytes).
 */
export function hashRaw(data: Buffer, algo: HashAlgorithm = 'sha1'): ObjectId {
  return createHash(algo === 'sha1' ? 'sha1' : 'sha256')
    .update(data)
    .digest('hex');
}

/**
 * Construct the standard Git object header:  `<type> <size>\0`
 */
export function buildHeader(type: string, size: number): Buffer {
  return Buffer.from(`${type} ${size}\0`, 'ascii');
}

/**
 * Convert a hex string ObjectId to a raw byte Buffer.
 */
export function hexToBuffer(hex: ObjectId): ObjectIdBuffer {
  return Buffer.from(hex, 'hex');
}

/**
 * Convert a raw byte Buffer to a hex string ObjectId.
 */
export function bufferToHex(buf: ObjectIdBuffer): ObjectId {
  return buf.toString('hex');
}

/**
 * Determine the algorithm from the length of an OID string.
 *  40  → sha1
 *  64  → sha256
 */
export function algorithmFromOid(oid: ObjectId): HashAlgorithm {
  if (oid.length === 40) return 'sha1';
  if (oid.length === 64) return 'sha256';
  throw new Error(`Invalid OID length ${oid.length}: expected 40 or 64`);
}
