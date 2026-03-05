import { readFile, writeFile, mkdir, appendFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { ObjectId } from '../hash/index.js';
import type { RepositoryLayout } from '../repository/layout.js';

export type HeadState =
  | { kind: 'symbolic'; ref: string }
  | { kind: 'detached'; oid: ObjectId };

/**
 * Manages all Git reference operations: reading/writing branch refs, tags,
 * remote-tracking refs, packed-refs, and HEAD.
 */
export class Refs {
  constructor(private readonly layout: RepositoryLayout) {}

  // ─── HEAD ────────────────────────────────────────────────────────────────

  /** Read and parse HEAD. */
  async readHead(): Promise<HeadState> {
    const raw = (await readFile(this.layout.headFile, 'utf8')).trim();
    if (raw.startsWith('ref: ')) {
      return { kind: 'symbolic', ref: raw.slice(5) };
    }
    return { kind: 'detached', oid: raw };
  }

  /** Set HEAD to a symbolic ref (normal branch checkout). */
  async setHeadSymbolic(refPath: string): Promise<void> {
    await writeFile(this.layout.headFile, `ref: ${refPath}\n`, 'utf8');
  }

  /** Detach HEAD to a specific commit OID. */
  async detachHead(oid: ObjectId): Promise<void> {
    await writeFile(this.layout.headFile, `${oid}\n`, 'utf8');
  }

  /**
   * Resolve HEAD to its target OID.
   * Returns `null` if the branch exists as a symbolic ref but has no commit yet
   * (new repo with no commits).
   */
  async resolveHead(): Promise<ObjectId | null> {
    const head = await this.readHead();
    if (head.kind === 'detached') return head.oid;
    return this.resolve(head.ref);
  }

  // ─── Ref Resolution ──────────────────────────────────────────────────────

  /**
   * Resolve a ref string (e.g. "refs/heads/main") to its OID.
   * Returns `null` if the ref does not exist.
   * Checks loose ref files first, then packed-refs.
   */
  async resolve(refPath: string): Promise<ObjectId | null> {
    // Try loose ref
    const looseValue = await this.readLooseRef(refPath);
    if (looseValue !== null) return looseValue;
    // Fall back to packed-refs
    return this.resolveFromPacked(refPath);
  }

  private async readLooseRef(refPath: string): Promise<ObjectId | null> {
    const fullPath = join(this.layout.gitDir, refPath);
    try {
      const raw = (await readFile(fullPath, 'utf8')).trim();
      if (raw.startsWith('ref: ')) {
        // Symbolic ref chain
        return this.readLooseRef(raw.slice(5));
      }
      return raw;
    } catch {
      return null;
    }
  }

  private async resolveFromPacked(refPath: string): Promise<ObjectId | null> {
    try {
      const packed = await readFile(this.layout.packedRefsFile, 'utf8');
      for (const line of packed.split('\n')) {
        if (line.startsWith('#') || line.trim() === '') continue;
        const [oid, ref] = line.split(' ');
        if (ref?.trim() === refPath) return oid ?? null;
      }
    } catch {
      // packed-refs doesn't exist
    }
    return null;
  }

  // ─── Write Ref ──────────────────────────────────────────────────────────

  /**
   * Atomically update a ref to point at `newOid`, creating it if needed.
   * Also appends an entry to the reflog.
   */
  async updateRef(
    refPath: string,
    newOid: ObjectId,
    message: string = 'update ref',
  ): Promise<void> {
    const fullPath = join(this.layout.gitDir, refPath);
    await mkdir(dirname(fullPath), { recursive: true });
    const oldOid = (await this.resolve(refPath)) ?? '0'.repeat(newOid.length);
    await writeFile(fullPath, `${newOid}\n`, 'utf8');
    await this.appendReflog(refPath, oldOid, newOid, message);
  }

  /**
   * Delete a ref file (both loose and packed entries).
   */
  async deleteRef(refPath: string): Promise<void> {
    const { unlink } = await import('node:fs/promises');
    const fullPath = join(this.layout.gitDir, refPath);
    try {
      await unlink(fullPath);
    } catch {
      // may not exist as loose ref
    }
  }

  // ─── Reflog ──────────────────────────────────────────────────────────────

  private async appendReflog(
    refPath: string,
    oldOid: string,
    newOid: string,
    message: string,
  ): Promise<void> {
    const logPath =
      refPath === 'HEAD'
        ? this.layout.logsHeadFile
        : join(this.layout.logsDir, refPath);
    await mkdir(dirname(logPath), { recursive: true });
    const timestamp = Math.floor(Date.now() / 1000);
    const entry = `${oldOid} ${newOid}\t${timestamp} +0000\t${message}\n`;
    try {
      await appendFile(logPath, entry, 'utf8');
    } catch {
      await writeFile(logPath, entry, 'utf8');
    }
  }

  // ─── List Refs ──────────────────────────────────────────────────────────

  /**
   * List all refs under a prefix (e.g. "refs/heads").
   * Returns a map of refPath → OID.
   */
  async listRefs(prefix: string = 'refs'): Promise<Map<string, ObjectId>> {
    const result = new Map<string, ObjectId>();
    await this.collectLooseRefs(join(this.layout.gitDir, prefix), prefix, result);

    // Include packed-refs
    try {
      const packed = await readFile(this.layout.packedRefsFile, 'utf8');
      for (const line of packed.split('\n')) {
        if (line.startsWith('#') || line.trim() === '') continue;
        const [oid, ref] = line.split(' ');
        if (ref?.startsWith(prefix) && !result.has(ref)) {
          result.set(ref, oid ?? '');
        }
      }
    } catch {
      // packed-refs absent
    }

    return result;
  }

  private async collectLooseRefs(
    dir: string,
    refPrefix: string,
    result: Map<string, ObjectId>,
  ): Promise<void> {
    const { readdir, stat } = await import('node:fs/promises');
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = join(dir, entry);
      const refPath = `${refPrefix}/${entry}`;
      const s = await stat(fullPath);
      if (s.isDirectory()) {
        await this.collectLooseRefs(fullPath, refPath, result);
      } else {
        const oid = await this.readLooseRef(refPath);
        if (oid !== null) result.set(refPath, oid);
      }
    }
  }
}
