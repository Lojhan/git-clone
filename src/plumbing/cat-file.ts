import type { ObjectDatabase } from '../objects/database.js';
import { deserializeTree } from '../objects/tree.js';
import type { GitObjectType } from '../objects/types.js';

export type CatFileMode = 'type' | 'size' | 'pretty' | 'raw';

export interface CatFileResult {
  type: GitObjectType;
  size: number;
  data: Buffer;
  pretty?: string;
}

/**
 * cat-file: inspect a repository object.
 *
 * Modes:
 *  - 'type'   → returns the object type string
 *  - 'size'   → returns the uncompressed payload byte length
 *  - 'pretty' → returns a human-readable representation
 *  - 'raw'    → returns the raw payload buffer
 */
export async function catFile(
  oid: string,
  mode: CatFileMode,
  db: ObjectDatabase,
): Promise<CatFileResult> {
  const { type, content } = await db.readRaw(oid);

  if (mode === 'type') {
    return { type, size: content.length, data: Buffer.from(type), pretty: type };
  }
  if (mode === 'size') {
    const sizeStr = String(content.length);
    return { type, size: content.length, data: Buffer.from(sizeStr), pretty: sizeStr };
  }
  if (mode === 'raw') {
    return { type, size: content.length, data: content };
  }

  // pretty-print
  let pretty: string;
  switch (type) {
    case 'blob':
      pretty = content.toString('utf8');
      break;
    case 'tree': {
      const tree = deserializeTree(content);
      pretty = tree.entries
        .map(e => `${e.mode.padStart(6, '0')} ${e.mode === '040000' ? 'tree' : 'blob'} ${e.oid}\t${e.name}`)
        .join('\n');
      break;
    }
    case 'commit':
      pretty = content.toString('utf8');
      break;
    case 'tag':
      pretty = content.toString('utf8');
      break;
    default:
      pretty = content.toString('utf8');
  }

  return { type, size: content.length, data: content, pretty };
}
