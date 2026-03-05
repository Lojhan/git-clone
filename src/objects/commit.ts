import type { Commit, Identity } from './types.js';

/**
 * Serialize a Commit object into its raw text payload (before zlib compression).
 *
 * Format:
 *   tree <hash>\n
 *   [parent <hash>\n]*
 *   author <identity>\n
 *   committer <identity>\n
 *   [gpgsig <signature-with-continued-lines>\n]
 *   \n
 *   <message>
 */
export function serializeCommit(commit: Commit): Buffer {
  const lines: string[] = [];
  lines.push(`tree ${commit.tree}`);
  for (const p of commit.parents) {
    lines.push(`parent ${p}`);
  }
  lines.push(`author ${formatIdentity(commit.author)}`);
  lines.push(`committer ${formatIdentity(commit.committer)}`);

  if (commit.gpgSig !== undefined) {
    // gpgsig header: first line is "gpgsig <first-line-of-sig>"
    // continuation lines are prefixed with a single space
    const sigLines = commit.gpgSig.split('\n');
    lines.push(`gpgsig ${sigLines.join('\n ')}`);
  }

  lines.push(''); // blank line separating header from message
  lines.push(commit.message);
  return Buffer.from(lines.join('\n'), 'utf8');
}

/**
 * Deserialize raw commit text payload into a Commit object.
 */
export function deserializeCommit(raw: Buffer): Commit {
  const text = raw.toString('utf8');
  // Split header block from message at first double-newline
  const sepIdx = text.indexOf('\n\n');
  if (sepIdx === -1) {
    throw new Error('Malformed commit: missing header/body separator');
  }
  const header = text.slice(0, sepIdx);
  const message = text.slice(sepIdx + 2);

  let tree = '';
  const parents: string[] = [];
  let author: Identity | undefined;
  let committer: Identity | undefined;
  let gpgSig: string | undefined;

  // Parse each header line; gpgsig spans multiple lines (continuation = leading space)
  let i = 0;
  const headerLines = header.split('\n');
  while (i < headerLines.length) {
    const line = headerLines[i] ?? '';
    // Collect continuation lines (start with a space)
    let value = '';
    const colonIdx = line.indexOf(' ');
    if (colonIdx === -1) { i++; continue; }
    const key = line.slice(0, colonIdx);
    value = line.slice(colonIdx + 1);

    i++;
    while (i < headerLines.length && (headerLines[i] ?? '').startsWith(' ')) {
      value += '\n' + (headerLines[i] ?? '').slice(1);
      i++;
    }

    switch (key) {
      case 'tree':    tree = value; break;
      case 'parent':  parents.push(value); break;
      case 'author':  author = parseIdentity(value); break;
      case 'committer': committer = parseIdentity(value); break;
      case 'gpgsig':  gpgSig = value; break;
    }
  }

  if (!tree) throw new Error('Commit missing tree header');
  if (!author) throw new Error('Commit missing author header');
  if (!committer) throw new Error('Commit missing committer header');

  return {
    type: 'commit',
    tree,
    parents,
    author,
    committer,
    ...(gpgSig !== undefined ? { gpgSig } : {}),
    message,
  };
}

/**
 * Format an Identity as the Git wire string:
 *   Name <email> <unix-timestamp> <timezone>
 */
export function formatIdentity(id: Identity): string {
  return `${id.name} <${id.email}> ${id.timestamp} ${id.timezone}`;
}

/**
 * Parse a Git identity string into an Identity object.
 * Format: `Name <email> timestamp timezone`
 */
export function parseIdentity(s: string): Identity {
  // Match: everything up to < as name, then email, then timestamp, then tz
  const m = s.match(/^(.+?) <([^>]*)> (\d+) ([+-]\d{4})$/);
  if (!m) throw new Error(`Cannot parse identity: ${s}`);
  const [, name = '', email = '', tsStr = '', tz = ''] = m;
  return {
    name,
    email,
    timestamp: parseInt(tsStr, 10),
    timezone: tz,
  };
}
