#!/usr/bin/env node
/**
 * git-ts — a Git implementation in TypeScript.
 *
 * Usage: git-ts <command> [args...]
 */

import { resolve, join } from 'node:path';
import process from 'node:process';

// ─── Entry ───────────────────────────────────────────────────────────────────

const [, , command, ...args] = process.argv;

if (!command || command === '--help' || command === '-h') {
  printHelp();
  process.exit(0);
}

if (command === '--version' || command === '-v') {
  console.log('git-ts 0.1.0');
  process.exit(0);
}

// Route to sub-command
try {
  await runCommand(command, args);
} catch (err) {
  console.error(`error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}

// ─── Router ──────────────────────────────────────────────────────────────────

async function runCommand(cmd: string, argv: string[]): Promise<void> {
  switch (cmd) {
    case 'init':       return cmdInit(argv);
    case 'clone':      return cmdClone(argv);
    case 'add':        return cmdAdd(argv);
    case 'commit':     return cmdCommit(argv);
    case 'status':     return cmdStatus(argv);
    case 'log':        return cmdLog(argv);
    case 'diff':       return cmdDiff(argv);
    case 'branch':     return cmdBranch(argv);
    case 'tag':        return cmdTag(argv);
    case 'fetch':      return cmdFetch(argv);
    case 'push':       return cmdPush(argv);
    case 'checkout':   return cmdCheckout(argv);
    case 'hash-object':return cmdHashObject(argv);
    case 'cat-file':   return cmdCatFile(argv);
    case 'write-tree': return cmdWriteTree(argv);
    case 'ls-files':   return cmdLsFiles(argv);
    default:
      throw new Error(`unknown command: '${cmd}'. Run 'git-ts --help' for usage.`);
  }
}

// ─── Commands ─────────────────────────────────────────────────────────────────

async function cmdInit(argv: string[]): Promise<void> {
  const { initRepository } = await import('../repository/init.js');
  const dir  = argv[0] ? resolve(argv[0]) : process.cwd();
  const bare = argv.includes('--bare');
  const result = await initRepository({ path: dir, bare });
  console.log(`Initialized empty Git repository in ${result.layout.gitDir}`);
}

async function cmdClone(argv: string[]): Promise<void> {
  const { clone } = await import('../transport/clone.js');
  const url = argv[0];
  if (!url) throw new Error('usage: git-ts clone <url> [<dir>]');
  const dir = argv.find(a => !a.startsWith('-')) !== url
    ? resolve(argv.find(a => !a.startsWith('-') && a !== url) ?? '')
    : resolve(url.split('/').pop()?.replace(/\.git$/, '') ?? 'repo');

  const depth = parseOptInt(argv, '--depth');
  const branch = parseOptStr(argv, '--branch') ?? parseOptStr(argv, '-b');
  console.log(`Cloning into '${dir}'...`);
  const result = await clone(url, dir, {
    ...(branch ? { branch } : {}),
    ...(depth ? { depth } : {}),
  });
  console.log(`done. ${result.objectCount} objects received.`);
}

async function cmdAdd(argv: string[]): Promise<void> {
  const { add } = await import('../plumbing/add.js');
  const { Repository } = await import('../repository/repository.js');
  if (argv.length === 0) throw new Error('usage: git-ts add <pathspec>...');
  const repo  = await Repository.open(process.cwd());
  // Resolve paths relative to cwd, then make relative to workdir
  const paths = argv.filter(a => !a.startsWith('-'));
  const index = await add(paths, repo);
  await repo.saveIndex(index);
}

async function cmdCommit(argv: string[]): Promise<void> {
  const { commit } = await import('../plumbing/commit.js');
  const { Repository } = await import('../repository/repository.js');
  const message = parseOptStr(argv, '-m') ?? parseOptStr(argv, '--message');
  if (!message) throw new Error('usage: git-ts commit -m <message>');
  const repo = await Repository.open(process.cwd());
  const oid  = await commit({ message: message.endsWith('\n') ? message : message + '\n' }, repo);
  const head = await repo.refs.readHead();
  const branch = head.kind === 'symbolic'
    ? head.ref.replace(/^refs\/heads\//, '')
    : oid.slice(0, 7);
  console.log(`[${branch} ${oid.slice(0, 7)}] ${message.split('\n')[0]}`);
}

async function cmdStatus(_argv: string[]): Promise<void> {
  const { status, formatStatus } = await import('../plumbing/status.js');
  const { Repository } = await import('../repository/repository.js');
  const repo   = await Repository.open(process.cwd());
  const result = await status(repo);
  console.log(formatStatus(result));
}

async function cmdLog(argv: string[]): Promise<void> {
  const { log, formatLogOneline, formatLogFull } = await import('../plumbing/log.js');
  const { Repository } = await import('../repository/repository.js');
  const oneline  = argv.includes('--oneline');
  const maxCount = parseOptInt(argv, '--max-count') ?? parseOptInt(argv, '-n');
  const repo     = await Repository.open(process.cwd());
  const entries  = await log(repo, {
    ...(maxCount !== undefined ? { maxCount } : {}),
  });
  if (entries.length === 0) {
    console.log('(no commits)');
    return;
  }
  for (const e of entries) {
    console.log(oneline ? formatLogOneline(e) : formatLogFull(e));
    if (!oneline) console.log('');
  }
}

async function cmdDiff(argv: string[]): Promise<void> {
  const { diffCached, diffWorktree, formatDiff } = await import('../plumbing/diff.js');
  const { Repository } = await import('../repository/repository.js');
  const cached = argv.includes('--cached') || argv.includes('--staged');
  const repo   = await Repository.open(process.cwd());
  const files  = cached ? await diffCached(repo) : await diffWorktree(repo);
  if (files.length === 0) return;
  for (const f of files) process.stdout.write(formatDiff(f));
}

async function cmdBranch(argv: string[]): Promise<void> {
  const { listBranches, createBranch, deleteBranch, renameBranch, formatBranches }
    = await import('../plumbing/branch.js');
  const { Repository } = await import('../repository/repository.js');
  const repo = await Repository.open(process.cwd());

  if (argv.includes('-d') || argv.includes('--delete')) {
    const name = argv[argv.indexOf('-d') !== -1 ? argv.indexOf('-d') + 1 : argv.indexOf('--delete') + 1];
    if (!name) throw new Error('usage: git-ts branch -d <branch>');
    await deleteBranch(repo, name);
    console.log(`Deleted branch ${name}`);
    return;
  }
  if (argv.includes('-m') || argv.includes('--move')) {
    const idx = argv.indexOf('-m') !== -1 ? argv.indexOf('-m') : argv.indexOf('--move');
    const [oldName, newName] = [argv[idx + 1], argv[idx + 2]];
    if (!oldName || !newName) throw new Error('usage: git-ts branch -m <old> <new>');
    await renameBranch(repo, oldName, newName);
    console.log(`Renamed branch ${oldName} to ${newName}`);
    return;
  }

  const name = argv.find(a => !a.startsWith('-'));
  if (name) {
    await createBranch(repo, name);
    console.log(`Created branch '${name}'`);
    return;
  }

  const branches = await listBranches(repo);
  console.log(formatBranches(branches));
}

async function cmdTag(argv: string[]): Promise<void> {
  const { listTags, createTag, deleteTag, formatTags } = await import('../plumbing/tag.js');
  const { Repository } = await import('../repository/repository.js');
  const repo = await Repository.open(process.cwd());

  if (argv.includes('-d') || argv.includes('--delete')) {
    const idx  = argv.indexOf('-d') !== -1 ? argv.indexOf('-d') : argv.indexOf('--delete');
    const name = argv[idx + 1];
    if (!name) throw new Error('usage: git-ts tag -d <tag>');
    await deleteTag(repo, name);
    console.log(`Deleted tag '${name}'`);
    return;
  }

  const message = parseOptStr(argv, '-m') ?? parseOptStr(argv, '--message');
  const name    = argv.find(a => !a.startsWith('-'));

  if (name) {
    await createTag(repo, name, message ? { message } : {});
    return;
  }

  const tags = await listTags(repo);
  if (tags.length > 0) console.log(formatTags(tags));
}

async function cmdFetch(argv: string[]): Promise<void> {
  const { fetch } = await import('../transport/fetch.js');
  const { Repository } = await import('../repository/repository.js');
  const remote = argv.find(a => !a.startsWith('-')) ?? 'origin';
  const depth  = parseOptInt(argv, '--depth');
  const repo   = await Repository.open(process.cwd());
  const result = await fetch(repo, { remote, ...(depth ? { depth } : {}) });
  if (result.objectCount > 0) {
    console.log(`Received ${result.objectCount} objects.`);
  }
  for (const r of result.updatedRefs) {
    const from = r.oldOid?.slice(0, 7) ?? '0000000';
    console.log(`  ${from}..${r.newOid.slice(0, 7)}  ${r.localRef}`);
  }
  if (result.updatedRefs.length === 0 && result.objectCount === 0) {
    console.log('Already up to date.');
  }
}

async function cmdPush(argv: string[]): Promise<void> {
  const { push } = await import('../transport/push.js');
  const { Repository } = await import('../repository/repository.js');
  const force    = argv.includes('-f') || argv.includes('--force');
  const remote   = argv.find(a => !a.startsWith('-')) ?? 'origin';
  // remaining non-flag args after remote name are refspecs
  const refspecs = argv.filter(a => !a.startsWith('-') && a !== remote);
  const repo     = await Repository.open(process.cwd());

  // Build auth header from env token (GH_TOKEN, GITHUB_TOKEN, or GIT_TOKEN)
  const token = process.env['GH_TOKEN'] ?? process.env['GITHUB_TOKEN'] ?? process.env['GIT_TOKEN'];
  const httpOptions = token
    ? { headers: { Authorization: `Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}` } }
    : undefined;

  const result = await push(repo, {
    remote,
    force,
    ...(refspecs.length > 0 ? { refspecs } : {}),
    ...(httpOptions ? { httpOptions } : {}),
  });

  if (result.objectCount > 0) {
    console.log(`Writing objects: 100% (${result.objectCount}/${result.objectCount}), done.`);
  }
  for (const r of result.refs) {
    if (r.ok) {
      console.log(`  * [new branch]  ${remote} -> ${r.refName}`);
    } else {
      console.error(`  ! [rejected]    ${r.refName}: ${r.message ?? 'unknown error'}`);
    }
  }
  if (result.refs.length === 0 && result.objectCount === 0) {
    console.log('Everything up-to-date');
  }
}

async function cmdCheckout(argv: string[]): Promise<void> {
  const { checkout }   = await import('../plumbing/checkout.js');
  const { createBranch } = await import('../plumbing/branch.js');
  const { Repository } = await import('../repository/repository.js');
  const repo   = await Repository.open(process.cwd());
  const newBranch = argv.includes('-b');
  const name   = argv.find(a => !a.startsWith('-'));

  if (!name) throw new Error('usage: git-ts checkout [-b] <branch>');

  if (newBranch) {
    await createBranch(repo, name);
  }

  // Update HEAD to point at the branch
  const refPath = `refs/heads/${name}`;
  const oid = await repo.refs.resolve(refPath);
  if (!oid) throw new Error(`Branch '${name}' not found`);
  await repo.refs.setHeadSymbolic(refPath);
  await checkout(repo);
  console.log(`Switched to branch '${name}'`);
}

async function cmdHashObject(argv: string[]): Promise<void> {
  const { hashObject: runHashObject, hashObjectFromBuffer } = await import('../plumbing/hash-object.js');
  const write = argv.includes('-w');
  const type  = (parseOptStr(argv, '-t') ?? 'blob') as import('../objects/types.js').GitObjectType;
  const files = argv.filter(a => !a.startsWith('-') && a !== type);
  if (files.length === 0) throw new Error('usage: git-ts hash-object [-w] [-t <type>] <file>...');
  let db: import('../objects/database.js').ObjectDatabase | undefined;
  if (write) {
    const { Repository } = await import('../repository/repository.js');
    db = (await Repository.open(process.cwd())).db;
  } else {
    const { ObjectDatabase } = await import('../objects/database.js');
    db = new ObjectDatabase(join(process.cwd(), '.git', 'objects'), 'sha1');
  }
  for (const file of files) {
    const oid = await runHashObject(resolve(file), db, { write, type });
    console.log(oid);
  }
}

async function cmdCatFile(argv: string[]): Promise<void> {
  const { catFile } = await import('../plumbing/cat-file.js');
  const { Repository } = await import('../repository/repository.js');
  const flagArg = argv.find(a => a.startsWith('-'))?.slice(1);
  const oid     = argv.find(a => !a.startsWith('-'));
  if (!flagArg || !oid) throw new Error('usage: git-ts cat-file (-t | -s | -p) <oid>');
  const modeMap: Record<string, import('../plumbing/cat-file.js').CatFileMode> = {
    t: 'type', s: 'size', p: 'pretty', e: 'type',
  };
  const mode = modeMap[flagArg] ?? 'pretty';
  const repo = await Repository.open(process.cwd());
  const result = await catFile(oid, mode, repo.db);
  if (mode === 'pretty') {
    process.stdout.write(result.pretty ?? result.data.toString('utf8'));
  } else {
    console.log(result.pretty);
  }
}

async function cmdWriteTree(_argv: string[]): Promise<void> {
  const { writeTree } = await import('../plumbing/write-tree.js');
  const { Repository } = await import('../repository/repository.js');
  const repo  = await Repository.open(process.cwd());
  const index = await repo.getIndex();
  const oid   = await writeTree(index, repo.db);
  console.log(oid);
}

async function cmdLsFiles(argv: string[]): Promise<void> {
  const { Repository } = await import('../repository/repository.js');
  const repo  = await Repository.open(process.cwd());
  const index = await repo.getIndex();
  const stage = argv.includes('-s') || argv.includes('--stage');
  for (const e of index.entries) {
    if (stage) {
      console.log(`${e.mode} ${e.oid} 0\t${e.path}`);
    } else {
      console.log(e.path);
    }
  }
}

// ─── Help ─────────────────────────────────────────────────────────────────────

function printHelp(): void {
  console.log(`usage: git-ts <command> [<args>]

Common commands:
  init [<dir>]                       Create an empty repository
  clone <url> [<dir>]                Clone a remote repository
  add <path>...                      Stage files
  commit -m <message>                Create a commit
  status                             Show working tree status
  log [--oneline] [-n <count>]       Show commit history
  diff [--cached]                    Show changes
  branch [<name> | -d <name>]        List / create / delete branches
  tag [<name> | -d <name>]           List / create / delete tags
  fetch [<remote>]                   Download from remote
  push [<remote>] [<refspec>...]     Upload to remote
  checkout [-b] <branch>             Switch branches
  hash-object [-w] [-t <type>] <f>   Hash an object
  cat-file (-t | -s | -p) <oid>      Inspect an object
  write-tree                         Write index as a tree
  ls-files [-s]                      List staged files`);
}

// ─── Argument helpers ─────────────────────────────────────────────────────────

function parseOptStr(argv: string[], flag: string): string | undefined {
  const i = argv.indexOf(flag);
  if (i === -1) {
    // --flag=value form
    const prefix = `${flag}=`;
    const kv = argv.find(a => a.startsWith(prefix));
    return kv?.slice(prefix.length);
  }
  return argv[i + 1];
}

function parseOptInt(argv: string[], flag: string): number | undefined {
  const v = parseOptStr(argv, flag);
  if (v === undefined) return undefined;
  const n = parseInt(v, 10);
  return Number.isNaN(n) ? undefined : n;
}
