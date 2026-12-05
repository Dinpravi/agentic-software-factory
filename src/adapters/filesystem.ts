import {
  accessSync,
  constants,
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';

/**
 * Narrow filesystem port used by the factory core.
 * The core depends on this interface, never on `node:fs` directly,
 * so tests can substitute an in-memory implementation.
 */
export interface FileSystemPort {
  isDirectory(path: string): boolean;
  isWritable(path: string): boolean;
}

/**
 * File read/write port used by stores such as the ticket repository.
 *
 * Methods throw on failure, like `node:fs`. Thrown errors carry a string
 * `code` property where one applies ("ENOENT", "EEXIST", "EACCES", ...);
 * read it with `fsErrorCode` from ./fs-errors.js. Callers translate these into results.
 */
export interface FileStoragePort {
  exists(path: string): boolean;
  /** Size of a file in bytes. Lets callers reject huge files before reading them. */
  fileSize(path: string): number;
  readTextFile(path: string): string;
  /** Creates a new file. Must throw with code "EEXIST" if the file already exists. */
  writeTextFileExclusive(path: string, data: string): void;
  /** Names (not paths) of the regular files directly inside `dir`. */
  listFiles(dir: string): string[];
}

export { fsErrorCode } from './fs-errors.js';

export const nodeFileSystem: FileSystemPort & FileStoragePort = {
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
  exists(p) {
    return existsSync(p);
  },
  fileSize(p) {
    return statSync(p).size;
  },
  readTextFile(p) {
    return readFileSync(p, 'utf8');
  },
  writeTextFileExclusive(p, data) {
    // "wx" fails with EEXIST instead of overwriting, atomically at the OS level.
    writeFileSync(p, data, { encoding: 'utf8', flag: 'wx' });
  },
  listFiles(dir) {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name);
  },
};
