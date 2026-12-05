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
