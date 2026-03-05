import type { AnnotatedTag, Identity, GitObjectType } from './types.js';
import { formatIdentity, parseIdentity } from './commit.js';

/**
 * Serialize an annotated tag into its raw text payload.
 *
 * Format:
 *   object <hash>\n
 *   type <type>\n
 *   tag <name>\n
 *   tagger <identity>\n
 *   [gpgsig <signature>\n]
 *   \n
 *   <message>
 */
export function serializeTag(tag: AnnotatedTag): Buffer {
  const lines: string[] = [];
  lines.push(`object ${tag.object}`);
  lines.push(`type ${tag.objectType}`);
  lines.push(`tag ${tag.tag}`);
  lines.push(`tagger ${formatIdentity(tag.tagger)}`);

  if (tag.gpgSig !== undefined) {
    const sigLines = tag.gpgSig.split('\n');
    lines.push(`gpgsig ${sigLines.join('\n ')}`);
  }

  lines.push(''); // blank-line separator
  lines.push(tag.message);
  return Buffer.from(lines.join('\n'), 'utf8');
}

/**
 * Deserialize a raw tag text payload into an AnnotatedTag object.
 */
export function deserializeTag(raw: Buffer): AnnotatedTag {
  const text = raw.toString('utf8');
  const sepIdx = text.indexOf('\n\n');
  if (sepIdx === -1) throw new Error('Malformed tag: missing header/body separator');
  const header = text.slice(0, sepIdx);
  const message = text.slice(sepIdx + 2);

  let object = '';
  let objectType: GitObjectType = 'commit';
  let tagName = '';
  let tagger: Identity | undefined;
  let gpgSig: string | undefined;

  let i = 0;
  const headerLines = header.split('\n');
  while (i < headerLines.length) {
    const line = headerLines[i] ?? '';
    const colonIdx = line.indexOf(' ');
    if (colonIdx === -1) { i++; continue; }
    const key = line.slice(0, colonIdx);
    let value = line.slice(colonIdx + 1);
    i++;
    while (i < headerLines.length && (headerLines[i] ?? '').startsWith(' ')) {
      value += `\n${(headerLines[i] ?? '').slice(1)}`;
      i++;
    }
    switch (key) {
      case 'object': object = value; break;
      case 'type':   objectType = value as GitObjectType; break;
      case 'tag':    tagName = value; break;
      case 'tagger': tagger = parseIdentity(value); break;
      case 'gpgsig': gpgSig = value; break;
    }
  }

  if (!object) throw new Error('Tag missing object header');
  if (!tagName) throw new Error('Tag missing tag header');
  if (!tagger)  throw new Error('Tag missing tagger header');

  return {
    type: 'tag',
    object,
    objectType,
    tag: tagName,
    tagger,
    ...(gpgSig !== undefined ? { gpgSig } : {}),
    message,
  };
}
