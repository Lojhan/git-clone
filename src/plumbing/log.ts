/**
 * `git log` — walk the commit graph and return a list of commits.
 */

import { Repository } from '../repository/repository.js';
import type { Commit } from '../objects/types.js';
import type { ObjectId } from '../hash/index.js';

export interface LogEntry {
  oid: ObjectId;
  commit: Commit;
}

export interface LogOptions {
  /** Start from this OID instead of HEAD. */
  startOid?: ObjectId;
  /** Maximum number of commits to return. */
  maxCount?: number;
  /** Follow only the first parent. */
  firstParentOnly?: boolean;
}

/**
 * Walk the commit graph starting from HEAD (or `opts.startOid`) and return
 * entries in reverse-chronological order.
 */
export async function log(
  repo: Repository,
  opts: LogOptions = {},
): Promise<LogEntry[]> {
  const startOid = opts.startOid ?? await repo.refs.resolveHead();
  if (!startOid) return [];

  const maxCount = opts.maxCount ?? Infinity;
  const entries: LogEntry[] = [];
  const visited = new Set<ObjectId>();
  // BFS/topo queue
  const queue: ObjectId[] = [startOid];

  while (queue.length > 0 && entries.length < maxCount) {
    const oid = queue.shift()!;
    if (visited.has(oid)) continue;
    visited.add(oid);

    let commit: Commit;
    try {
      const obj = await repo.db.readObject(oid);
      if (obj.type !== 'commit') continue;
      commit = obj;
    } catch {
      break;
    }

    entries.push({ oid, commit });

    const parents = opts.firstParentOnly ? commit.parents.slice(0, 1) : commit.parents;
    for (const p of parents) {
      if (!visited.has(p)) queue.push(p);
    }
  }

  return entries;
}

/** Format a single log entry like `git log --oneline`. */
export function formatLogOneline(entry: LogEntry): string {
  const short = entry.oid.slice(0, 7);
  const subject = entry.commit.message.split('\n')[0] ?? '';
  return `${short} ${subject}`;
}

/** Format a log entry like `git log` (full format). */
export function formatLogFull(entry: LogEntry): string {
  const { commit, oid } = entry;
  const lines: string[] = [];
  lines.push(`commit ${oid}`);
  if (commit.parents.length > 1) {
    lines.push(`Merge: ${commit.parents.map(p => p.slice(0, 7)).join(' ')}`);
  }
  lines.push(`Author: ${commit.author.name} <${commit.author.email}>`);
  const date = new Date(commit.author.timestamp * 1000).toUTCString();
  lines.push(`Date:   ${date}`);
  lines.push('');
  for (const line of commit.message.split('\n')) {
    lines.push(`    ${line}`);
  }
  return lines.join('\n');
}
