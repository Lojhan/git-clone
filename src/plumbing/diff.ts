/**
 * `git diff` — produce a unified diff between two blob contents.
 *
 * Implements the Myers O(ND) diff algorithm and formats output as a
 * standard unified diff (--- a/  +++ b/  @@ headers).
 */

import { Repository } from '../repository/repository.js';

export interface DiffOptions {
  /** Number of context lines around each hunk (default 3). */
  context?: number;
}

export interface DiffFile {
  path: string;
  oldOid: string | null;
  newOid: string | null;
  hunks: DiffHunk[];
}

export interface DiffHunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: DiffLine[];
}

export interface DiffLine {
  kind: '+' | '-' | ' ';
  content: string;
}

// ─── Public API ──────────────────────────────────────────────────────────────

/**
 * Diff HEAD against the index (staged changes).
 */
export async function diffCached(
  repo: Repository,
  opts: DiffOptions = {},
): Promise<DiffFile[]> {
  const headOid = await repo.refs.resolveHead();
  const headTree = new Map<string, string>();
  if (headOid) {
    const commitObj = await repo.db.readObject(headOid);
    if (commitObj.type === 'commit') {
      await walkTree(repo, commitObj.tree, '', headTree);
    }
  }

  const index = await repo.getIndex();
  const indexMap = new Map<string, string>();
  for (const e of index.entries) indexMap.set(e.path, e.oid);

  const paths = new Set([...headTree.keys(), ...indexMap.keys()]);
  const files: DiffFile[] = [];

  for (const path of [...paths].sort()) {
    const oldOid = headTree.get(path) ?? null;
    const newOid = indexMap.get(path)  ?? null;
    if (oldOid === newOid) continue;
    const file = await diffOids(repo, path, oldOid, newOid, opts);
    files.push(file);
  }
  return files;
}

/**
 * Diff the index against the worktree (unstaged changes).
 */
export async function diffWorktree(
  repo: Repository,
  opts: DiffOptions = {},
): Promise<DiffFile[]> {
  const { readFile } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const index = await repo.getIndex();
  const files: DiffFile[] = [];

  for (const entry of index.entries) {
    const fullPath = join(repo.layout.workdir, entry.path);
    let diskContent: Buffer;
    try {
      diskContent = await readFile(fullPath);
    } catch {
      // File deleted on disk
      const file = await diffOids(repo, entry.path, entry.oid, null, opts);
      files.push(file);
      continue;
    }
    // Write a temporary blob to get its oid, then compare
    const diskOid = await repo.db.writeBlob(diskContent);
    if (diskOid !== entry.oid) {
      const file = await diffOids(repo, entry.path, entry.oid, diskOid, opts);
      files.push(file);
    }
  }
  return files;
}

/**
 * Diff two arbitrary OIDs (pass `null` for /dev/null).
 */
export async function diffOids(
  repo: Repository,
  path: string,
  oldOid: string | null,
  newOid: string | null,
  opts: DiffOptions = {},
): Promise<DiffFile> {
  const oldLines = oldOid ? await readBlobLines(repo, oldOid) : [];
  const newLines = newOid ? await readBlobLines(repo, newOid) : [];
  const hunks = buildHunks(oldLines, newLines, opts.context ?? 3);
  return { path, oldOid, newOid, hunks };
}

/** Render a DiffFile as a unified diff string. */
export function formatDiff(file: DiffFile): string {
  if (file.hunks.length === 0) return '';
  const a = file.oldOid ? `a/${file.path}` : '/dev/null';
  const b = file.newOid ? `b/${file.path}` : '/dev/null';
  const lines: string[] = [
    `diff --git ${a} ${b}`,
    `--- ${a}`,
    `+++ ${b}`,
  ];
  for (const hunk of file.hunks) {
    lines.push(
      `@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@`,
    );
    for (const l of hunk.lines) {
      lines.push(`${l.kind}${l.content}`);
    }
  }
  return lines.join('\n') + '\n';
}

// ─── Myers diff ──────────────────────────────────────────────────────────────

/** Compute the edit script (sequence of +/-/= operations) via Myers diff. */
function myersDiff(a: string[], b: string[]): Array<'+' | '-' | '='> {
  const n = a.length, m = b.length;
  const max = n + m;
  if (max === 0) return [];

  // V[k] stores the furthest-reaching x coordinate along diagonal k
  const v: number[] = new Array(2 * max + 1).fill(0);
  // Store each snapshot of v to reconstruct the path
  const trace: number[][] = [];

  outer: for (let d = 0; d <= max; d++) {
    trace.push([...v]);
    for (let k = -d; k <= d; k += 2) {
      const ki = k + max;
      let x: number;
      if (k === -d || (k !== d && v[ki - 1]! < v[ki + 1]!)) {
        x = v[ki + 1]!;
      } else {
        x = v[ki - 1]! + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[ki] = x;
      if (x >= n && y >= m) { trace.push([...v]); break outer; }
    }
  }

  // Backtrack to build edit script
  const script: Array<'+' | '-' | '='> = [];
  let x = n, y = m;
  for (let d = trace.length - 1; d > 0; d--) {
    const prev = trace[d - 1]!;
    const k = x - y;
    const ki = k + max;
    const prevK = (k === -d + 1 || (k !== d - 1 && (prev[ki - 1] ?? -1) < (prev[ki + 1] ?? -1)))
      ? k + 1 : k - 1;
    const prevKi = prevK + max;
    const prevX = prev[prevKi] ?? 0;
    const prevY = prevX - prevK;

    while (x > prevX + 1 && y > prevY + 1) { x--; y--; script.push('='); }
    if (d > 0) {
      if (x === prevX + 1 && y === prevY) {
        x--; script.push('-');
      } else if (y === prevY + 1 && x === prevX) {
        y--; script.push('+');
      } else if (x > prevX) {
        x--; y--; script.push('=');
      }
    }
  }
  while (x > 0 && y > 0) { x--; y--; script.push('='); }
  while (x > 0) { x--; script.push('-'); }
  while (y > 0) { y--; script.push('+'); }
  return script.reverse();
}

function buildHunks(
  oldLines: string[],
  newLines: string[],
  context: number,
): DiffHunk[] {
  const edits = myersDiff(oldLines, newLines);

  // Expand edit script into lines
  interface Edit { kind: '+' | '-' | '='; oldIdx: number; newIdx: number; content: string }
  const expanded: Edit[] = [];
  let oi = 0, ni = 0;
  for (const kind of edits) {
    if (kind === '-') {
      expanded.push({ kind, oldIdx: oi, newIdx: -1, content: oldLines[oi] ?? '' });
      oi++;
    } else if (kind === '+') {
      expanded.push({ kind, oldIdx: -1, newIdx: ni, content: newLines[ni] ?? '' });
      ni++;
    } else {
      expanded.push({ kind: '=', oldIdx: oi, newIdx: ni, content: oldLines[oi] ?? '' });
      oi++; ni++;
    }
  }

  // Group into hunks using context radius
  const hunks: DiffHunk[] = [];
  let i = 0;
  while (i < expanded.length) {
    if (expanded[i]!.kind === '=') { i++; continue; }
    // Found a change — grab context before
    const start = Math.max(0, i - context);
    let end = i;
    // Extend to include all changes + trailing context
    while (end < expanded.length) {
      if (expanded[end]!.kind !== '=') {
        end = Math.min(expanded.length - 1, end + context) + 1;
      } else if (end < i + context) {
        end++;
      } else {
        break;
      }
    }
    const slice = expanded.slice(start, end);
    const firstOld = slice.find(e => e.oldIdx >= 0);
    const firstNew = slice.find(e => e.newIdx >= 0);
    const oldAdds = slice.filter(e => e.kind !== '+').length;
    const newAdds = slice.filter(e => e.kind !== '-').length;
    const hunk: DiffHunk = {
      oldStart: (firstOld?.oldIdx ?? 0) + 1,
      oldCount: oldAdds,
      newStart: (firstNew?.newIdx ?? 0) + 1,
      newCount: newAdds,
      lines:    slice.map(e => ({ kind: e.kind === '=' ? ' ' : e.kind, content: e.content })),
    };
    hunks.push(hunk);
    i = end;
  }
  return hunks;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

async function readBlobLines(repo: Repository, oid: string): Promise<string[]> {
  const obj = await repo.db.readObject(oid);
  if (obj.type !== 'blob') return [];
  return obj.content.toString('utf8').split('\n');
}

async function walkTree(
  repo: Repository,
  treeOid: string,
  prefix: string,
  out: Map<string, string>,
): Promise<void> {
  const treeObj = await repo.db.readObject(treeOid);
  if (treeObj.type !== 'tree') return;
  for (const entry of treeObj.entries) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.mode === '040000') {
      await walkTree(repo, entry.oid, path, out);
    } else {
      out.set(path, entry.oid);
    }
  }
}
