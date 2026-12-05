import path from 'node:path';

/**
 * Returns true when `child` is `parent` itself or lies anywhere beneath it.
 * Both paths are resolved first, so `..` segments cannot be used to escape.
 */
export function isPathInside(parent: string, child: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** True when neither path contains the other. */
export function arePathsDisjoint(a: string, b: string): boolean {
  return !isPathInside(a, b) && !isPathInside(b, a);
}

/**
 * Resolves `target` against `base` and throws if the result escapes `base`.
 * Use this before any write that originates from ticket or model input.
 */
export function resolveWithin(base: string, target: string): string {
  const resolved = path.resolve(base, target);
  if (!isPathInside(base, resolved)) {
    throw new Error(`Path "${target}" resolves outside of "${base}"`);
  }
  return resolved;
}

/**
 * Checks a "/"-separated path that should be relative to some base (a path
 * from a ticket, a model or a report). Returns a reason when it is unsafe:
 * empty, absolute (POSIX root, drive letter, UNC or "~"), containing a ".."
 * segment, a backslash, or a NUL byte. Returns undefined when it is safe.
 */
export function relativePathProblem(rel: string): string | undefined {
  if (rel === '' || rel === '.') return 'the path is empty';
  if (rel.includes('\0')) return 'the path contains a NUL byte';
  if (rel.includes('\\')) return 'the path contains a backslash';
  if (rel.startsWith('/') || /^[A-Za-z]:/.test(rel) || rel.startsWith('~')) return 'the path is absolute';
  if (rel.split('/').includes('..')) return 'the path contains a ".." segment';
  return undefined;
}
