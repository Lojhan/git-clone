/**
 * `git tag` — create, list, and delete tags.
 *
 * Supports both lightweight tags (a ref pointing directly at an object)
 * and annotated tags (a tag object with a message).
 */

import type { Repository } from '../repository/repository.js';
import type { ObjectId } from '../hash/index.js';
import type { AnnotatedTag, Identity } from '../objects/types.js';

export interface TagInfo {
  name: string;
  oid: ObjectId;
  /** The OID the tag points at (deref'd through tag objects). */
  targetOid: ObjectId;
  annotated: boolean;
  message?: string;
}

export interface CreateTagOptions {
  /** The OID to tag (default: HEAD). */
  target?: ObjectId;
  /** If set, create an annotated tag with this message. */
  message?: string;
  /** Tagger identity for annotated tags (default: repo user identity). */
  tagger?: Identity;
}

/**
 * List all tags.
 */
export async function listTags(repo: Repository): Promise<TagInfo[]> {
  const refs = await repo.refs.listRefs('refs/tags');
  const tags: TagInfo[] = [];

  for (const [ref, oid] of refs) {
    const name = ref.replace(/^refs\/tags\//, '');
    let targetOid = oid;
    let annotated = false;
    let message: string | undefined;

    try {
      const obj = await repo.db.readObject(oid);
      if (obj.type === 'tag') {
        annotated  = true;
        targetOid  = obj.object;
        message    = obj.message;
      }
    } catch { /* lightweight */ }

    tags.push({ name, oid, targetOid, annotated, ...(message !== undefined ? { message } : {}) });
  }
  return tags.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Create a new tag.
 */
export async function createTag(
  repo: Repository,
  name: string,
  opts: CreateTagOptions = {},
): Promise<void> {
  const refPath = `refs/tags/${name}`;
  const existing = await repo.refs.resolve(refPath);
  if (existing) throw new Error(`Tag '${name}' already exists`);

  let targetOid = opts.target ?? await repo.refs.resolveHead();
  if (!targetOid) throw new Error('Cannot create tag: no commits in repository');

  // Determine what type we are tagging
  const obj = await repo.db.readObject(targetOid);

  if (opts.message !== undefined) {
    // Annotated tag
    const timestamp   = Math.floor(Date.now() / 1000);
    let tagger = opts.tagger;
    if (!tagger) {
      const id = await repo.getUserIdentity();
      tagger = { name: id.name, email: id.email, timestamp, timezone: localTz() };
    }
    const tagObj: Omit<AnnotatedTag, 'type'> = {
      object:     targetOid,
      objectType: obj.type,
      tag:        name,
      tagger,
      message:    opts.message,
    };
    targetOid = await repo.db.writeTag(tagObj);
  }

  await repo.refs.updateRef(refPath, targetOid, `tag: ${name}`);
}

/**
 * Delete a tag.
 */
export async function deleteTag(repo: Repository, name: string): Promise<void> {
  const refPath = `refs/tags/${name}`;
  const existing = await repo.refs.resolve(refPath);
  if (!existing) throw new Error(`Tag '${name}' not found`);
  await repo.refs.deleteRef(refPath);
}

export function formatTags(tags: TagInfo[]): string {
  return tags.map(t => t.name).join('\n');
}

function localTz(): string {
  const off  = -new Date().getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const h    = String(Math.floor(Math.abs(off) / 60)).padStart(2, '0');
  const m    = String(Math.abs(off) % 60).padStart(2, '0');
  return `${sign}${h}${m}`;
}
