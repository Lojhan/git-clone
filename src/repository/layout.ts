import { join } from 'node:path';

/**
 * All paths inside a Git repository, relative to the `.git` directory.
 */
export class RepositoryLayout {
  constructor(
    /** Absolute path to the working directory (or to `.git` itself for bare repos). */
    public readonly workdir: string,
    public readonly bare: boolean = false,
  ) {}

  /** Absolute path to the `.git` directory (or workdir root for bare repos). */
  get gitDir(): string {
    return this.bare ? this.workdir : join(this.workdir, '.git');
  }

  get objectsDir(): string {
    return join(this.gitDir, 'objects');
  }

  get objectsPackDir(): string {
    return join(this.gitDir, 'objects', 'pack');
  }

  get objectsInfoDir(): string {
    return join(this.gitDir, 'objects', 'info');
  }

  get refsDir(): string {
    return join(this.gitDir, 'refs');
  }

  get refsHeadsDir(): string {
    return join(this.gitDir, 'refs', 'heads');
  }

  get refsTagsDir(): string {
    return join(this.gitDir, 'refs', 'tags');
  }

  get refsRemotesDir(): string {
    return join(this.gitDir, 'refs', 'remotes');
  }

  get headFile(): string {
    return join(this.gitDir, 'HEAD');
  }

  get configFile(): string {
    return join(this.gitDir, 'config');
  }

  get indexFile(): string {
    return join(this.gitDir, 'index');
  }

  get hooksDir(): string {
    return join(this.gitDir, 'hooks');
  }

  get infoDir(): string {
    return join(this.gitDir, 'info');
  }

  get infoExcludeFile(): string {
    return join(this.gitDir, 'info', 'exclude');
  }

  get logsDir(): string {
    return join(this.gitDir, 'logs');
  }

  get logsHeadFile(): string {
    return join(this.gitDir, 'logs', 'HEAD');
  }

  get packedRefsFile(): string {
    return join(this.gitDir, 'packed-refs');
  }

  /** Path to a branch ref file, e.g. `refs/heads/main`. */
  branchRef(branchName: string): string {
    return join(this.gitDir, 'refs', 'heads', branchName);
  }

  /** Path to a tag ref file, e.g. `refs/tags/v1.0`. */
  tagRef(tagName: string): string {
    return join(this.gitDir, 'refs', 'tags', tagName);
  }

  /** Path to a loose object (sharded by the first 2 hex chars). */
  loosePath(oid: string): string {
    return join(this.objectsDir, oid.slice(0, 2), oid.slice(2));
  }
}
