import { accessSync, constants, statSync } from 'node:fs';

/**
 * Narrow filesystem port used by the factory core.
 * The core depends on this interface, never on `node:fs` directly,
 * so tests can substitute an in-memory implementation.
 */
export interface FileSystemPort {
  isDirectory(path: string): boolean;
  isWritable(path: string): boolean;
}

export const nodeFileSystem: FileSystemPort = {
  isDirectory(p) {
    try {
      return statSync(p).isDirectory();
    } catch {
      return false;
    }
  },
  isWritable(p) {
    try {
      accessSync(p, constants.W_OK);
      return true;
    } catch {
      return false;
    }
  },
};
