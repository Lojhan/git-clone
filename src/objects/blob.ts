import type { Blob } from './types.js';

/**
 * Serialize the raw content buffer for a blob.
 * The blob payload IS the raw file bytes — no extra structure.
 */
export function serializeBlob(content: Buffer): Buffer {
  return content;
}

/**
 * Deserialize raw object content bytes into a Blob.
 */
export function deserializeBlob(raw: Buffer): Blob {
  return { type: 'blob', content: raw };
}
