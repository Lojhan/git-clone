import { mkdir, writeFile, access } from 'node:fs/promises';
import { constants } from 'node:fs';
import type { HashAlgorithm } from '../hash/index.js';
import { RepositoryLayout } from './layout.js';

export interface InitOptions {
  /** Working directory path for a non-bare repo, or the repo path for bare. */
  path: string;
  bare?: boolean;
  initialBranch?: string;
  algo?: HashAlgorithm;
}

export interface InitResult {
  layout: RepositoryLayout;
  /** True if the repository was freshly created, false if it already existed. */
  created: boolean;
}

/**
 * Minimum default config written on `git init`.
 */
function buildDefaultConfig(bare: boolean, algo: HashAlgorithm): string {
  const lines = [
    '[core]',
    `\trepositoryformatversion = 0`,
    `\tfilemode = true`,
    `\tbare = ${bare}`,
    `\tlogallrefupdates = true`,
  ];
  if (algo === 'sha256') {
    lines.push('[extensions]', '\tobjectFormat = sha256');
  }
  return lines.join('\n') + '\n';
}

/**
 * Default info/exclude content — same text as shipped in real Git.
 */
const INFO_EXCLUDE = `# git ls-files --others --exclude-from=.git/info/exclude
# Lines that start with '#' are comments.
# For a project mostly in C, the following would be a good set of
# exclude patterns (uncomment them if you want to use them):
# *.[oa]
# *~
`;

/**
 * Initialize a new Git repository.
 *
 * Equivalent to `git init [--bare] [--initial-branch=<name>]`.
 */
export async function initRepository(opts: InitOptions): Promise<InitResult> {
  const { path, bare = false, initialBranch = 'main', algo = 'sha1' } = opts;
  const layout = new RepositoryLayout(path, bare);

  // Check for existing repository
  let alreadyExists = false;
  try {
    await access(layout.headFile, constants.F_OK);
    alreadyExists = true;
  } catch {
    // doesn't exist — we'll create it
  }

  // Create required directories
  const dirs = [
    layout.objectsDir,
    layout.objectsPackDir,
    layout.objectsInfoDir,
    layout.refsDir,
    layout.refsHeadsDir,
    layout.refsTagsDir,
    layout.refsRemotesDir,
    layout.hooksDir,
    layout.infoDir,
    layout.logsDir,
  ];

  for (const dir of dirs) {
    await mkdir(dir, { recursive: true });
  }

  // Write HEAD pointing at the initial branch
  await writeFile(
    layout.headFile,
    `ref: refs/heads/${initialBranch}\n`,
    { encoding: 'utf8' },
  );

  // Write minimal config
  await writeFile(layout.configFile, buildDefaultConfig(bare, algo), {
    encoding: 'utf8',
  });

  // Write info/exclude
  await writeFile(layout.infoExcludeFile, INFO_EXCLUDE, { encoding: 'utf8' });

  return { layout, created: !alreadyExists };
}
