import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { arePathsDisjoint, isPathInside, resolveWithin } from '../src/safety/paths.js';

const base = path.resolve('/virtual/ws');

describe('isPathInside', () => {
  it('treats a path as inside itself', () => {
    expect(isPathInside(base, base)).toBe(true);
  });
  it('detects nested paths', () => {
    expect(isPathInside(base, path.join(base, 'a/b'))).toBe(true);
  });
  it('is not fooled by shared prefixes', () => {
    expect(isPathInside(base, `${base}-other`)).toBe(false);
  });
  it('is not fooled by .. traversal', () => {
    expect(isPathInside(base, path.join(base, 'a/../../escape'))).toBe(false);
  });
});

describe('arePathsDisjoint', () => {
  it('is false for nested paths in either direction', () => {
    expect(arePathsDisjoint(base, path.join(base, 'x'))).toBe(false);
    expect(arePathsDisjoint(path.join(base, 'x'), base)).toBe(false);
  });
  it('is true for siblings', () => {
    expect(arePathsDisjoint(path.join(base, 'a'), path.join(base, 'b'))).toBe(true);
  });
});

describe('resolveWithin', () => {
  it('resolves a relative path inside the base', () => {
    expect(resolveWithin(base, 'src/file.ts')).toBe(path.join(base, 'src/file.ts'));
  });
  it('throws on traversal outside the base', () => {
    expect(() => resolveWithin(base, '../secrets')).toThrow(/outside/);
  });
  it('throws on an absolute path outside the base', () => {
    expect(() => resolveWithin(base, '/etc/passwd')).toThrow(/outside/);
  });
  it('resolves "." to the base itself', () => {
    expect(resolveWithin(base, '.')).toBe(base);
  });
  it('allows .. segments that stay inside the base', () => {
    expect(resolveWithin(base, 'a/../b')).toBe(path.join(base, 'b'));
  });
  it('throws on a sibling directory sharing the base name as a prefix', () => {
    expect(() => resolveWithin(base, '../ws-evil/x')).toThrow(/outside/);
  });
});

