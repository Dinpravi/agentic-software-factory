import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import path from 'node:path';
import type { ReadError, WorkspaceReaderPort } from '../../factory/validation/port.js';
import { isPathInside } from '../../safety/paths.js';
import { fsErrorCode } from '../fs-errors.js';

/** The node:fs calls the reader uses, injectable so it is testable in memory. */
export interface ReaderFs {
  lstat(p: string): { isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean; size: number };
  /** Reads at most `maxBytes + 1` bytes of a regular file without following a final symlink. */
  readNoFollow(p: string, maxBytes: number): Uint8Array;
}

/** O_NOFOLLOW where the platform has it (POSIX), so a link swapped in at the last moment is not followed. */
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);

export const nodeReaderFs: ReaderFs = {
  lstat: (p) => lstatSync(p),
  readNoFollow(p, maxBytes) {
    const fd = openSync(p, OPEN_FLAGS);
    try {
      if (!fstatSync(fd).isFile()) throw Object.assign(new Error(`${p} is not a regular file`), { code: 'ENOTFILE' });
      const buffer = Buffer.alloc(maxBytes + 1);
      let total = 0;
      for (;;) {
        const n = readSync(fd, buffer, total, buffer.length - total, null);
        if (n === 0 || total + n >= buffer.length) {
          total += n;
          break;
        }
        total += n;
      }
      return new Uint8Array(buffer.buffer, buffer.byteOffset, total);
    } finally {
      closeSync(fd);
    }
  },
};

function failure(code: ReadError['code'], message: string) {
  return { ok: false as const, error: { code, message } };
}

/**
 * Reads workspace files for validation. Read-only (files are opened
 * O_RDONLY), refuses paths that leave the canonical root, refuses a
 * symbolic link anywhere between the root and the file, and never reads
 * more than the limit.
 */
export function createWorkspaceReader(fs: ReaderFs = nodeReaderFs): WorkspaceReaderPort {
  return {
    read(root, relPath, maxBytes) {
      if (relPath === '' || relPath.includes('\0') || path.isAbsolute(relPath)) return failure('outside_workspace', `"${relPath}" is not a workspace-relative path`);
      const target = path.resolve(root, relPath);
      if (!isPathInside(root, target) || target === path.resolve(root)) return failure('outside_workspace', `"${relPath}" is outside the workspace`);

      // lstat every component below the root: a symlinked directory is refused too.
      const parts = path.relative(root, target).split(path.sep);
      let current = path.resolve(root);
      try {
        for (const [i, part] of parts.entries()) {
          current = path.join(current, part);
          const stat = fs.lstat(current);
          if (stat.isSymbolicLink()) return failure('symlink', `${path.relative(root, current)} is a symbolic link, which is not followed`);
          const last = i === parts.length - 1;
          if (!last && !stat.isDirectory()) return failure('not_found', `${relPath} does not exist`);
          if (last && !stat.isFile()) return failure('not_a_file', `${relPath} is not a regular file`);
          if (last && stat.size > maxBytes) return failure('too_large', `${relPath} is larger than ${maxBytes} bytes and was not inspected`);
        }
        const bytes = fs.readNoFollow(target, maxBytes);
        if (bytes.byteLength > maxBytes) return failure('too_large', `${relPath} is larger than ${maxBytes} bytes and was not inspected`);
        return { ok: true, value: { bytes, size: bytes.byteLength } };
      } catch (error) {
        const code = fsErrorCode(error);
        if (code === 'ENOENT' || code === 'ENOTDIR') return failure('not_found', `${relPath} does not exist`);
        if (code === 'ELOOP') return failure('symlink', `${relPath} is a symbolic link, which is not followed`);
        if (code === 'ENOTFILE') return failure('not_a_file', `${relPath} is not a regular file`);
        return failure('unreadable', `${relPath} cannot be read${code ? ` (${code})` : ''}`);
      }
    },
  };
}

export const nodeWorkspaceReader: WorkspaceReaderPort = createWorkspaceReader();
