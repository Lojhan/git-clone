import { encodeSizeVar, decodeSizeVar } from '../utils/encode.js';

/**
 * Git delta instruction stream encoder and decoder.
 *
 * A delta payload starts with the source (base) and target sizes encoded as
 * variable-length integers, followed by instructions:
 *
 *   COPY  (1xxxxxxx): copy N bytes from base at offset O → append to target
 *   INSERT(0xxxxxxx): insert N literal bytes immediately following the opcode
 *
 * See: https://github.com/git/git/blob/master/Documentation/technical/pack-format.txt
 */

// ─── Public types ───────────────────────────────────────────────────────────

type CopyInstruction = {
  kind: 'copy';
  offset: number;
  size: number;
};

type InsertInstruction = {
  kind: 'insert';
  data: Buffer;
};

export type DeltaInstruction = CopyInstruction | InsertInstruction;

// ─── Apply ──────────────────────────────────────────────────────────────────

/**
 * Apply a parsed delta to its base object to reconstruct the target.
 */
export function applyDelta(base: Buffer, delta: Buffer): Buffer {
  let i = 0;

  // Read base size (unused for reconstruction but must be consumed)
  const { bytesRead: b1 } = decodeSizeVar(delta, i);
  i += b1;

  // Read target size
  const { value: targetSize, bytesRead: b2 } = decodeSizeVar(delta, i);
  i += b2;

  const out = Buffer.allocUnsafe(targetSize);
  let outOffset = 0;

  while (i < delta.length) {
    const opcode = delta[i] ?? 0;
    i++;

    if (opcode & 0x80) {
      let copyOffset = 0;
      let copySize   = 0;

      if (opcode & 0x01) { copyOffset |= delta[i] ?? 0;           i++; }
      if (opcode & 0x02) { copyOffset |= (delta[i] ?? 0) << 8;    i++; }
      if (opcode & 0x04) { copyOffset |= (delta[i] ?? 0) << 16;   i++; }
      if (opcode & 0x08) { copyOffset |= (delta[i] ?? 0) << 24;   i++; }

      if (opcode & 0x10) { copySize |= delta[i] ?? 0;             i++; }
      if (opcode & 0x20) { copySize |= (delta[i] ?? 0) << 8;      i++; }
      if (opcode & 0x40) { copySize |= (delta[i] ?? 0) << 16;     i++; }

      // A size of 0 means 0x10000 (65536)
      if (copySize === 0) copySize = 0x10000;

      base.copy(out, outOffset, copyOffset, copyOffset + copySize);
      outOffset += copySize;
    } else if (opcode > 0) {
      // ── INSERT instruction ───────────────────────────────────────────────
      const insertSize = opcode & 0x7f;
      delta.copy(out, outOffset, i, i + insertSize);
      outOffset += insertSize;
      i += insertSize;
    } else {
      throw new Error('Invalid delta opcode 0x00');
    }
  }

  if (outOffset !== targetSize) {
    throw new Error(
      `Delta apply error: expected ${targetSize} bytes, produced ${outOffset}`,
    );
  }

  return out;
}

// ─── Build ──────────────────────────────────────────────────────────────────

/**
 * Build a delta from `base` to `target` using a simple but correct block-
 * matching heuristic:
 *
 *   1. Build a hash of 16-byte blocks from the base.
 *   2. Scan `target` for matching blocks; emit COPY when found, INSERT otherwise.
 *
 * Real Git uses a more sophisticated rolling hash with larger blocks, but this
 * implementation is correct and sufficient for testing.
 */
export function buildDelta(base: Buffer, target: Buffer): Buffer {
  const BLOCK = 16;

  // Build block index: block-hash → list of base offsets
  const blockIndex = new Map<string, number[]>();
  for (let i = 0; i + BLOCK <= base.length; i += BLOCK) {
    const key = base.subarray(i, i + BLOCK).toString('base64');
    const list = blockIndex.get(key) ?? [];
    list.push(i);
    blockIndex.set(key, list);
  }

  const instructions: DeltaInstruction[] = [];
  let ti = 0;

  while (ti < target.length) {
    if (ti + BLOCK <= target.length) {
      const key = target.subarray(ti, ti + BLOCK).toString('base64');
      const offsets = blockIndex.get(key);
      if (offsets !== undefined && offsets.length > 0) {
        // Extend the match as far as possible
        const baseOff = offsets[0] ?? 0;
        let len = BLOCK;
        while (
          ti + len < target.length &&
          baseOff + len < base.length &&
          target[ti + len] === base[baseOff + len]
        ) {
          len++;
        }
        instructions.push({ kind: 'copy', offset: baseOff, size: len });
        ti += len;
        continue;
      }
    }
    // No match: collect up to 127 literal bytes for an INSERT
    let insertEnd = ti + 1;
    while (insertEnd < target.length && insertEnd - ti < 0x7f) {
      // Peek ahead: if next BLOCK bytes match, stop collecting
      if (insertEnd + BLOCK <= target.length) {
        const key = target.subarray(insertEnd, insertEnd + BLOCK).toString('base64');
        if (blockIndex.has(key)) break;
      }
      insertEnd++;
    }
    instructions.push({ kind: 'insert', data: target.subarray(ti, insertEnd) });
    ti = insertEnd;
  }

  return encodeInstructions(base.length, target.length, instructions);
}

function encodeInstructions(
  baseSize: number,
  targetSize: number,
  instructions: DeltaInstruction[],
): Buffer {
  const parts: Buffer[] = [];
  parts.push(encodeSizeVar(baseSize));
  parts.push(encodeSizeVar(targetSize));

  for (const instr of instructions) {
    if (instr.kind === 'copy') {
      parts.push(encodeCopyInstruction(instr.offset, instr.size));
    } else {
      // INSERT
      const { data } = instr;
      parts.push(Buffer.from([data.length & 0x7f]));
      parts.push(data);
    }
  }

  return Buffer.concat(parts);
}

function encodeCopyInstruction(offset: number, size: number): Buffer {
  const bytes: number[] = [];
  let opcode = 0x80;

  const offsetBytes: number[] = [];
  let o = offset;
  for (let bit = 0; bit < 4; bit++) {
    const b = o & 0xff;
    if (b !== 0) {
      opcode |= (1 << bit);
      offsetBytes.push(b);
    }
    o >>>= 8;
  }

  const sizeBytes: number[] = [];
  let s = size === 0x10000 ? 0 : size;
  for (let bit = 0; bit < 3; bit++) {
    const b = s & 0xff;
    if (b !== 0) {
      opcode |= (1 << (bit + 4));
      sizeBytes.push(b);
    }
    s >>>= 8;
  }

  bytes.push(opcode, ...offsetBytes, ...sizeBytes);
  return Buffer.from(bytes);
}
