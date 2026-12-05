/**
 * Unit-test guard: unit tests must use in-memory fakes, never the real
 * filesystem, network or child processes.
 *
 * Every function exported by the guarded Node modules is replaced with one
 * that records the call and throws. Calls are recorded (not just thrown)
 * because production code such as `nodeFileSystem` deliberately swallows
 * errors, which would otherwise hide an accidental real I/O call.
 * Any recorded call fails the test that made it.
 */
import { afterEach, beforeEach, expect, vi } from 'vitest';

const violations: string[] = [];

function guard(moduleName: string, actual: object): Record<string, unknown> {
  const wrapped: Record<string, unknown> = { ...actual };
  for (const [key, value] of Object.entries(actual)) {
    if (typeof value === 'function' && !/^[A-Z]/.test(key)) {
      wrapped[key] = (..._args: unknown[]) => {
        violations.push(`${moduleName}.${key}`);
        throw new Error(`Unit tests must not call ${moduleName}.${key}; use an in-memory fake.`);
      };
    }
  }
  return { ...wrapped, default: wrapped };
}

vi.mock('node:fs', async (importOriginal) => guard('node:fs', await importOriginal<object>()));
vi.mock('node:fs/promises', async (importOriginal) =>
  guard('node:fs/promises', await importOriginal<object>()),
);
vi.mock('node:child_process', async (importOriginal) =>
  guard('node:child_process', await importOriginal<object>()),
);
vi.mock('node:net', async (importOriginal) => guard('node:net', await importOriginal<object>()));
vi.mock('node:http', async (importOriginal) => guard('node:http', await importOriginal<object>()));
vi.mock('node:https', async (importOriginal) => guard('node:https', await importOriginal<object>()));

beforeEach(() => {
  violations.length = 0;
  vi.stubGlobal('fetch', (..._args: unknown[]) => {
    violations.push('fetch');
    throw new Error('Unit tests must not make network requests.');
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  expect(violations, 'real I/O attempted during a unit test').toEqual([]);
});

/** Exposed so the guard itself can be tested. */
export function takeViolations(): string[] {
  return violations.splice(0);
}
