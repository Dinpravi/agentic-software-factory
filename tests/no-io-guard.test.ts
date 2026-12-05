import { describe, expect, it } from 'vitest';
import { nodeFileSystem } from '../src/adapters/filesystem.js';
import { takeViolations } from './setup/no-io.js';

/**
 * Proves the guard in tests/setup/no-io.ts is active. Each test triggers a
 * real I/O attempt, asserts it was blocked, then clears the record so the
 * guard's afterEach does not fail this (intentional) test.
 */
describe('no-io guard', () => {
  it('blocks real filesystem access even when the caller swallows the error', () => {
    // nodeFileSystem catches errors and returns false, so only the recorded
    // violation reveals that a real fs call was attempted.
    expect(nodeFileSystem.isDirectory('/')).toBe(false);
    expect(takeViolations()).toEqual(['node:fs.statSync']);
  });

  it('blocks network requests via fetch', () => {
    expect(() => fetch('https://example.com')).toThrow(/network/);
    expect(takeViolations()).toEqual(['fetch']);
  });
});
