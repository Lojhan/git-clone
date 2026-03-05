import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { HashAlgorithm } from '../hash/index.js';

export interface HashObjectOptions {
  /** Write object to database */
  write?: boolean;
  /** Override type (default: 'blob') */
  type?: 'blob' | 'tree' | 'commit' | 'tag';
  algorithm?: HashAlgorithm;
}

/**
 * hash-object: compute object hash (and optionally persist to loose store).
 */
export async function hashObject(
  filePath: string,
  db: import('../objects/database.js').ObjectDatabase,
  opts: HashObjectOptions = {},
): Promise<string> {
  const type = opts.type ?? 'blob';
  const content = await readFile(filePath);
  if (opts.write) {
    return db.writeObject(type, content);
  }
  const { buildHeader } = await import('../hash/index.js');
  const algo = opts.algorithm ?? 'sha1';
  const header = buildHeader(type, content.length);
  const full = Buffer.concat([header, content]);
  return createHash(algo).update(full).digest('hex');
}

export interface HashObjectFromBufferOptions extends HashObjectOptions {
  /** Explicit content (overrides file read) */
  content: Buffer;
}

export async function hashObjectFromBuffer(
  content: Buffer,
  db: import('../objects/database.js').ObjectDatabase,
  opts: HashObjectFromBufferOptions,
): Promise<string> {
  const type = opts.type ?? 'blob';
  if (opts.write) {
    return db.writeObject(type, content);
  }
  const { buildHeader } = await import('../hash/index.js');
  const algo = opts.algorithm ?? 'sha1';
  const header = buildHeader(type, content.length);
  const full = Buffer.concat([header, content]);
  return createHash(algo).update(full).digest('hex');
}
