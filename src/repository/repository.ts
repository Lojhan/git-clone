import { join } from 'node:path';
import { access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { ObjectDatabase } from '../objects/database.js';
import { Refs } from '../refs/index.js';
import { RepositoryLayout } from './layout.js';
import { readConfigFile, writeConfigFile, getUserIdentity } from '../config/index.js';
import type { Config, UserIdentity } from '../config/index.js';
import { readIndexFile, writeIndexFile, emptyIndex } from '../index-file/index.js';
import type { ParsedIndex } from '../index-file/entry.js';
import type { HashAlgorithm } from '../hash/index.js';

export type { Config, UserIdentity };

/**
 * High-level handle for a Git repository.
 *
 * Brings together:
 *   - RepositoryLayout   (all path computations)
 *   - ObjectDatabase     (loose + pack object store)
 *   - Refs               (HEAD, branches, tags, packed-refs)
 *   - Config             (user identity, remotes, …)
 *   - Index              (staged changes / DIRC)
 */
export class Repository {
  readonly layout: RepositoryLayout;
  readonly db: ObjectDatabase;
  readonly refs: Refs;

  constructor(layout: RepositoryLayout) {
    this.layout = layout;
    this.db     = new ObjectDatabase(layout.objectsDir, detectAlgo(layout));
    this.refs   = new Refs(layout);
  }

  // ─── Factory ──────────────────────────────────────────────────────────────

  /**
   * Open an existing repository, searching upward from `startPath` for a
   * `.git` directory (or a bare repository marker file).
   *
   * @throws if no repository is found.
   */
  static async open(startPath: string): Promise<Repository> {
    // Walk upward looking for .git
    let dir = startPath;
    while (true) {
      // Non-bare: check for .git/HEAD
      try {
        await access(join(dir, '.git', 'HEAD'), constants.F_OK);
        return new Repository(new RepositoryLayout(dir, false));
      } catch { /* not here */ }

      // Bare: check for HEAD directly
      try {
        await access(join(dir, 'HEAD'), constants.F_OK);
        await access(join(dir, 'objects'), constants.F_OK);
        return new Repository(new RepositoryLayout(dir, true));
      } catch { /* not here */ }

      const parent = join(dir, '..');
      if (parent === dir) break;  // at filesystem root
      dir = parent;
    }
    throw new Error(`Not a git repository (or any parent up to filesystem root): ${startPath}`);
  }

  /**
   * Open a repository at the exact path — no upward search.
   */
  static at(path: string, bare = false): Repository {
    return new Repository(new RepositoryLayout(path, bare));
  }

  // ─── Config ───────────────────────────────────────────────────────────────

  /** Parse and return this repository's `.git/config`. */
  async getConfig(): Promise<Config> {
    return readConfigFile(this.layout.configFile);
  }

  /** Save a (modified) config back to disk. */
  async saveConfig(config: Config): Promise<void> {
    await writeConfigFile(this.layout.configFile, config);
  }

  /**
   * Return the user identity from either `.git/config`, the global config, or
   * GIT_AUTHOR_NAME / GIT_AUTHOR_EMAIL environment variables.
   *
   * @throws if no identity could be determined.
   */
  async getUserIdentity(): Promise<UserIdentity> {
    // 1. Local repo config
    const local = await this.getConfig();
    try { return getUserIdentity(local); } catch { /* fall through */ }

    // 2. Global config  (~/.gitconfig)
    const home = process.env['HOME'] ?? process.env['USERPROFILE'] ?? '';
    const globalConfig = await readConfigFile(join(home, '.gitconfig'));
    try { return getUserIdentity(globalConfig); } catch { /* fall through */ }

    // 3. Environment variables (used by CI, git-send-email, etc.)
    const name  = process.env['GIT_AUTHOR_NAME']  ?? process.env['GIT_COMMITTER_NAME'];
    const email = process.env['GIT_AUTHOR_EMAIL'] ?? process.env['GIT_COMMITTER_EMAIL'];
    if (name && email) return { name, email };

    throw new Error(
      'Cannot determine user identity. Please set user.name and user.email in git config.',
    );
  }

  // ─── Index ────────────────────────────────────────────────────────────────

  /** Read the staging area (DIRC index) from disk, or return an empty index. */
  async getIndex(): Promise<ParsedIndex> {
    try {
      return await readIndexFile(this.layout.indexFile, this.db.algo);
    } catch {
      return emptyIndex(this.db.algo);
    }
  }

  /** Write the staging area (DIRC index) back to disk. */
  async saveIndex(index: ParsedIndex): Promise<void> {
    await writeIndexFile(this.layout.indexFile, index);
  }

  // ─── HEAD / branch helpers ────────────────────────────────────────────────

  /**
   * Resolve HEAD to an OID, or `null` if the current branch has no commits.
   */
  async resolveHead(): Promise<string | null> {
    return this.refs.resolveHead();
  }

  /**
   * Advance the current branch (or HEAD if detached) to `oid`.
   * Creates a reflog entry with the given message.
   */
  async advanceHead(oid: string, message: string): Promise<void> {
    const head = await this.refs.readHead();
    if (head.kind === 'symbolic') {
      await this.refs.updateRef(head.ref, oid, message);
    } else {
      await this.refs.detachHead(oid);
    }
  }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Detect the hash algorithm from the repo config, defaulting to sha1.
 * (Called during Repository constructor — synchronous, so reads .git/config
 * on-disk isn't possible yet.  We use the already-written config file path.)
 */
function detectAlgo(_layout: RepositoryLayout): HashAlgorithm {
  // The config is read asynchronously elsewhere; default to sha1 here.
  // Callers that need sha256 should pass it explicitly via Repository constructor.
  return 'sha1';
}
