import path from 'node:path';
import type { ClockPort } from '../../src/adapters/clock.js';
import type { FileStoragePort } from '../../src/adapters/filesystem.js';
import type { RandomPort } from '../../src/adapters/random.js';

/** An error shaped like a Node.js filesystem error. */
export function fsError(code: string, message = `${code}: simulated failure`): Error {
  return Object.assign(new Error(message), { code });
}

type Operation = keyof FileStoragePort;

/**
 * In-memory implementation of FileStoragePort, with exclusive-create semantics
 * matching the real adapter. Supports injected failures per operation.
 */
export class MemoryFileStorage implements FileStoragePort {
  readonly files = new Map<string, string>();
  readonly dirs = new Set<string>();
  private readonly failures = new Map<Operation, Error>();

  constructor(dirs: readonly string[] = []) {
    for (const d of dirs) this.dirs.add(path.resolve(d));
  }

  /** Makes every later call to `op` throw `error` (until cleared). */
  failOn(op: Operation, error: Error): this {
    this.failures.set(op, error);
    return this;
  }

  clearFailures(): void {
    this.failures.clear();
  }

  private check(op: Operation): void {
    const error = this.failures.get(op);
    if (error) throw error;
  }

  exists(p: string): boolean {
    this.check('exists');
    const abs = path.resolve(p);
    return this.files.has(abs) || this.dirs.has(abs);
  }

  fileSize(p: string): number {
    this.check('fileSize');
    const content = this.files.get(path.resolve(p));
    if (content === undefined) throw fsError('ENOENT');
    return Buffer.byteLength(content, 'utf8');
  }

  readTextFile(p: string): string {
    this.check('readTextFile');
    const content = this.files.get(path.resolve(p));
    if (content === undefined) throw fsError('ENOENT');
    return content;
  }

  writeTextFileExclusive(p: string, data: string): void {
    this.check('writeTextFileExclusive');
    const abs = path.resolve(p);
    if (!this.dirs.has(path.dirname(abs))) throw fsError('ENOENT');
    if (this.files.has(abs)) throw fsError('EEXIST');
    this.files.set(abs, data);
  }

  listFiles(dir: string): string[] {
    this.check('listFiles');
    const abs = path.resolve(dir);
    if (!this.dirs.has(abs)) throw fsError('ENOENT');
    return [...this.files.keys()]
      .filter((f) => path.dirname(f) === abs)
      .map((f) => path.basename(f));
  }

  /** Test helper: put a file in place directly (parent dir is created). */
  seed(p: string, content: string): this {
    const abs = path.resolve(p);
    this.dirs.add(path.dirname(abs));
    this.files.set(abs, content);
    return this;
  }
}

/** A clock frozen at `iso` (or advanced manually). */
export function fixedClock(iso = '2026-12-05T09:30:00.000Z'): ClockPort & { set(iso: string): void } {
  let now = new Date(iso);
  return {
    now: () => new Date(now.getTime()),
    set: (next: string) => {
      now = new Date(next);
    },
  };
}

/** Deterministic random source: returns the given byte arrays in turn, then counts up. */
export function sequenceRandom(...sequence: number[][]): RandomPort {
  let call = 0;
  return {
    bytes(count) {
      const next = sequence[call];
      call++;
      if (next !== undefined) return Uint8Array.from(next);
      const out = new Uint8Array(count);
      out[count - 1] = call & 0xff;
      out[count - 2] = (call >> 8) & 0xff;
      return out;
    },
  };
}
