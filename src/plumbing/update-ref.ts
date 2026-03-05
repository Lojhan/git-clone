import type { Refs } from '../refs/index.js';

export interface UpdateRefOptions {
  /** The full ref path, e.g. 'refs/heads/main' */
  refName: string;
  newOid: string;
  /** Optional reflog message */
  message?: string;
  /** If set, fail unless current OID matches */
  expectedOid?: string;
}

/**
 * update-ref: atomically update a ref, optionally verifying the old value.
 * Returns the new OID.
 */
export async function updateRef(
  opts: UpdateRefOptions,
  refs: Refs,
): Promise<string> {
  if (opts.expectedOid !== undefined) {
    const current = await refs.resolve(opts.refName);
    if (current !== opts.expectedOid) {
      throw new Error(
        `update-ref: expected ${opts.refName} to be ${opts.expectedOid} but got ${current ?? '(missing)'}`,
      );
    }
  }

  await refs.updateRef(opts.refName, opts.newOid, opts.message ?? '');
  return opts.newOid;
}
