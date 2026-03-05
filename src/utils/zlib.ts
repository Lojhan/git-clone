import { deflate, inflate, constants } from 'node:zlib';
import { promisify } from 'node:util';

const deflateAsync = promisify(deflate);
const inflateAsync = promisify(inflate);

/**
 * Compress data using zlib deflate (RFC 1951).
 * Git stores all loose objects and packfile data compressed at best level.
 */
export async function zlibDeflate(data: Buffer): Promise<Buffer> {
  return (await deflateAsync(data, {
    level: constants.Z_BEST_COMPRESSION,
  })) as Buffer;
}

/**
 * Decompress data using zlib inflate.
 */
export async function zlibInflate(data: Buffer): Promise<Buffer> {
  return (await inflateAsync(data)) as Buffer;
}
