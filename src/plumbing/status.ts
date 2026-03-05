/**
 * `git status` — compare HEAD, the index, and the working tree.
 *
 * Categories returned:
 *   staged    — in index but different from HEAD  (new file / modified / deleted)
 *   unstaged  — on disk but different from index  (modified / deleted)
 *   untracked — on disk, not in index
 */

import { stat, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import type { Repository } from '../repository/repository.js';
import type { ObjectId } from '../hash/index.js';
import type { Stats } from 'node:fs';

export type StatusCode =
  | 'added'
  | 'modified'
  | 'deleted'
  | 'untracked';

export interface StatusEntry {
  path: string;
  staged:    StatusCode | null;
  unstaged:  StatusCode | null;
}

export interface StatusResult {
  branch: string | null;
  headOid: string | null;
  entries: StatusEntry[];
}

// ─── Main ────────────────────────────────────────────────────────────────────

export async function status(repo: Repository): Promise<StatusResult> {
  const head = await repo.refs.readHead();
  const branch = head.kind === 'symbolic'
    ? head.ref.replace(/^refs\/heads\//, '')
    : null;
  const headOid = await repo.refs.resolveHead();

  // Build HEAD tree map: path → oid
  const headTree = new Map<string, string>();
  if (headOid) {
    await collectTreeEntries(repo, headOid, '', headTree);
  }

  // Build index map: path → oid
  const index = await repo.getIndex();
  const indexMap = new Map<string, string>();
  for (const e of index.entries) {
    indexMap.set(e.path, e.oid);
  }

  // Staged changes: compare HEAD vs index
  const stagedPaths = new Set<string>([...headTree.keys(), ...indexMap.keys()]);
  const staged = new Map<string, StatusCode>();
  for (const path of stagedPaths) {
    const inHead  = headTree.get(path);
    const inIndex = indexMap.get(path);
    if (!inHead && inIndex)            staged.set(path, 'added');
    else if (inHead && !inIndex)       staged.set(path, 'deleted');
    else if (inHead !== inIndex)       staged.set(path, 'modified');
  }

  // Unstaged changes: compare index vs worktree
  const unstaged = new Map<string, StatusCode>();
  const untracked: string[] = [];
  const worktreeFiles = new Set<string>();
  await collectWorktreeFiles(repo.layout.workdir, repo.layout.workdir, worktreeFiles);

  for (const path of worktreeFiles) {
    if (path.startsWith('.git/') || path === '.git') continue;
    const inIndex = indexMap.get(path);
    if (!inIndex) {
      untracked.push(path);
    } else {
      // Compare actual content hash with index oid
      const diskOid = await hashFile(repo, join(repo.layout.workdir, path));
      if (diskOid !== inIndex) {
        unstaged.set(path, 'modified');
      }
    }
  }
  for (const path of indexMap.keys()) {
    if (!worktreeFiles.has(path)) {
      unstaged.set(path, 'deleted');
    }
  }

  // Merge all paths
  const allPaths = new Set([
    ...staged.keys(),
    ...unstaged.keys(),
    ...untracked,
  ]);

  const entries: StatusEntry[] = [...allPaths].sort().map(path => ({
    path,
    staged:   staged.get(path)   ?? null,
    unstaged: unstaged.has(path)
      ? unstaged.get(path)!
      : untracked.includes(path) ? 'untracked' : null,
  }));

  return { branch, headOid, entries };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

async function collectTreeEntries(
  repo: Repository,
  commitOid: string,
  prefix: string,
  out: Map<string, string>,
): Promise<void> {
  const commitObj = await repo.db.readObject(commitOid);
  if (commitObj.type !== 'commit') return;
  await walkTree(repo, commitObj.tree, '', out);
}

async function walkTree(
  repo: Repository,
  treeOid: ObjectId,
  prefix: string,
  out: Map<string, string>,
): Promise<void> {
  const treeObj = await repo.db.readObject(treeOid);
  if (treeObj.type !== 'tree') return;
  for (const entry of treeObj.entries) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.mode === '040000' || entry.mode === '160000') {
      if (entry.mode === '040000') {
        await walkTree(repo, entry.oid, path, out);
      }
    } else {
      out.set(path, entry.oid);
    }
  }
}

async function collectWorktreeFiles(
  base: string,
  dir: string,
  out: Set<string>,
): Promise<void> {
  const { readdir } = await import('node:fs/promises');
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (name === '.git') continue;
    const full = join(dir, name);
    const rel  = relative(base, full);
    let s: Stats;
    try { s = await stat(full); } catch { continue; }
    if (s.isDirectory()) {
      await collectWorktreeFiles(base, full, out);
    } else {
      out.add(rel);
    }
  }
}

async function hashFile(repo: Repository, fullPath: string): Promise<string> {
  let content: Buffer;
  try {
    content = await readFile(fullPath);
  } catch {
    return '';
  }
  const header = Buffer.from(`blob ${content.length}\0`);
  const algo = repo.db.algo === 'sha256' ? 'sha256' : 'sha1';
  return createHash(algo).update(header).update(content).digest('hex');
}

export function formatStatus(result: StatusResult): string {
  const lines: string[] = [];
  const branchLine = result.branch
    ? `On branch ${result.branch}`
    : `HEAD detached at ${result.headOid?.slice(0, 7) ?? 'unknown'}`;
  lines.push(branchLine);

  if (result.entries.length === 0) {
    lines.push('nothing to commit, working tree clean');
    return lines.join('\n');
  }

  const staged    = result.entries.filter(e => e.staged !== null);
  const unstaged  = result.entries.filter(e => e.unstaged !== null && e.unstaged !== 'untracked');
  const untracked = result.entries.filter(e => e.unstaged === 'untracked');

  if (staged.length > 0) {
    lines.push('\nChanges to be committed:');
    for (const e of staged) {
      lines.push(`\t${e.staged}:\t${e.path}`);
    }
  }
  if (unstaged.length > 0) {
    lines.push('\nChanges not staged for commit:');
    for (const e of unstaged) {
      lines.push(`\t${e.unstaged}:\t${e.path}`);
    }
  }
  if (untracked.length > 0) {
    lines.push('\nUntracked files:');
    for (const e of untracked) {
      lines.push(`\t${e.path}`);
    }
  }
  return lines.join('\n');
}
