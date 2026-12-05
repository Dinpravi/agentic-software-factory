import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type { Result } from '../types/index.js';
import { fsErrorCode } from './fs-errors.js';

/** One entry in a snapshot. Directories are implied by their contents. */
export type SnapshotEntry =
  | { readonly kind: 'file'; readonly size: number; readonly fingerprint: string }
  /** `target` is the link target resolved lexically; `resolved` its real path, or null if dangling. */
  | { readonly kind: 'symlink'; readonly target: string; readonly resolved: string | null }
  /** Sockets, devices, FIFOs. */
  | { readonly kind: 'other' };

export interface WorkspaceSnapshot {
  readonly root: string;
  /** Keyed by path relative to `root`, with "/" separators. */
  readonly entries: ReadonlyMap<string, SnapshotEntry>;
  /** Relative paths of directories skipped by name (their contents are not compared). */
  readonly skippedDirs: readonly string[];
}

export interface SnapshotOptions {
  /** Paths relative to the root to include; default: everything. Missing ones are ignored. */
  readonly include?: readonly string[];
  /** Directory names not descended into, e.g. ".git", "node_modules". */
  readonly skipDirNames?: readonly string[];
  readonly maxFiles: number;
  /** Files larger than this are fingerprinted by size and modification time instead of content. */
  readonly maxFileHashBytes: number;
  /** Once this many bytes were hashed, remaining files use size and modification time. */
  readonly maxTotalHashBytes: number;
}

export interface SnapshotError {
  readonly code: 'too_many_files' | 'unreadable';
  readonly message: string;
  readonly fsCode?: string;
}

/**
 * Observes a directory tree without changing it. Used to find out what an
 * execution provider actually changed, independently of what it claims.
 */
export interface WorkspaceInspectorPort {
  /** Canonical path with all symlinks resolved. Throws like node:fs (ENOENT, EACCES). */
  realpath(p: string): string;
  snapshot(root: string, options: SnapshotOptions): Result<WorkspaceSnapshot, SnapshotError>;
}

/** The node:fs calls the inspector uses, injectable so the walk is testable in memory. */
export interface InspectorFs {
  lstat(p: string): { isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean; size: number; mtimeMs: number };
  readdir(p: string): string[];
  readFile(p: string): Uint8Array;
  readlink(p: string): string;
  realpath(p: string): string;
}

export const nodeInspectorFs: InspectorFs = {
  lstat: (p) => lstatSync(p),
  readdir: (p) => readdirSync(p),
  readFile: (p) => readFileSync(p),
  readlink: (p) => readlinkSync(p),
  realpath: (p) => realpathSync(p),
};

function toRelative(root: string, abs: string): string {
  const rel = path.relative(root, abs);
  return rel === '' ? '.' : rel.split(path.sep).join('/');
}

/**
 * Walks a tree with lstat: symbolic links are recorded, never followed, so a
 * link pointing outside the root cannot pull outside files into the walk.
 */
export function createWorkspaceInspector(fs: InspectorFs = nodeInspectorFs): WorkspaceInspectorPort {
  return {
    realpath: (p) => fs.realpath(p),
    snapshot(root, options) {
      const entries = new Map<string, SnapshotEntry>();
      const skippedDirs: string[] = [];
      const skip = new Set(options.skipDirNames ?? []);
      let hashedBytes = 0;
      const stack = [...(options.include ?? ['.'])].reverse().map((rel) => path.resolve(root, rel));

      try {
        while (stack.length > 0) {
          const abs = stack.pop() ?? '';
          let stat: ReturnType<InspectorFs['lstat']>;
          try {
            stat = fs.lstat(abs);
          } catch (error) {
            if (fsErrorCode(error) === 'ENOENT') continue; // an included path that does not exist
            throw error;
          }
          const rel = toRelative(root, abs);

          if (stat.isSymbolicLink()) {
            const target = path.resolve(path.dirname(abs), fs.readlink(abs));
            let resolved: string | null = null;
            try {
              resolved = fs.realpath(abs);
            } catch {
              resolved = null; // dangling
            }
            entries.set(rel, { kind: 'symlink', target, resolved });
          } else if (stat.isDirectory()) {
            if (rel !== '.' && skip.has(path.basename(abs))) {
              skippedDirs.push(rel);
              continue;
            }
            const children = fs.readdir(abs).sort();
            for (let i = children.length - 1; i >= 0; i--) stack.push(path.join(abs, children[i] ?? ''));
            continue;
          } else if (stat.isFile()) {
            let fingerprint: string;
            if (stat.size <= options.maxFileHashBytes && hashedBytes + stat.size <= options.maxTotalHashBytes) {
              hashedBytes += stat.size;
              fingerprint = `sha256:${createHash('sha256').update(fs.readFile(abs)).digest('hex')}`;
            } else {
              fingerprint = `stat:${stat.size}:${stat.mtimeMs}`;
            }
            entries.set(rel, { kind: 'file', size: stat.size, fingerprint });
          } else {
            entries.set(rel, { kind: 'other' });
          }
          if (entries.size > options.maxFiles) {
            return {
              ok: false,
              error: { code: 'too_many_files', message: `more than ${options.maxFiles} files under ${root}` },
            };
          }
        }
      } catch (error) {
        const fsCode = fsErrorCode(error);
        return {
          ok: false,
          error: {
            code: 'unreadable',
            message: `could not read ${root}: ${error instanceof Error ? error.message : String(error)}`,
            ...(fsCode !== undefined ? { fsCode } : {}),
          },
        };
      }
      return { ok: true, value: { root, entries, skippedDirs } };
    },
  };
}

/** The real inspector, used by the CLI. */
export const nodeWorkspaceInspector: WorkspaceInspectorPort = createWorkspaceInspector();
