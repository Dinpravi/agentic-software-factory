/**
 * Pure helpers for filesystem errors. No Node imports, so core modules
 * (src/factory) can use them without depending on a Node implementation.
 */

/** Extracts the `code` of a filesystem error ("ENOENT", "EEXIST", ...), if it has one. */
export function fsErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const { code } = error as { code: unknown };
    if (typeof code === 'string') return code;
  }
  return undefined;
}
