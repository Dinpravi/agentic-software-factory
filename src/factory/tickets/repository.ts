import path from 'node:path';
import type { FileStoragePort } from '../../adapters/filesystem.js';
import { fsErrorCode } from '../../adapters/fs-errors.js';
import { resolveWithin } from '../../safety/paths.js';
import type { Result, Ticket, ValidationIssue } from '../../types/index.js';
import { isTicketId } from './id.js';
import { maxTicketFileBytes } from './input.js';
import { findDuplicateTicketIds, validateTicket } from './validation.js';

export type RepositoryErrorCode =
  | 'not_found'
  | 'duplicate'
  | 'invalid_id'
  | 'invalid_ticket'
  | 'corrupt'
  | 'io';

export interface RepositoryError {
  readonly code: RepositoryErrorCode;
  readonly message: string;
  readonly issues?: readonly ValidationIssue[];
}

export interface SkippedTicketFile {
  readonly file: string;
  readonly reason: string;
}

export interface TicketList {
  /** Valid tickets, oldest first. */
  readonly tickets: readonly Ticket[];
  /** Ticket files that could not be read or failed validation. */
  readonly skipped: readonly SkippedTicketFile[];
}

/** Storage abstraction for structured tickets. */
export interface TicketRepository {
  /** Saves a new ticket. Never overwrites: an existing ID is a `duplicate` error. */
  save(ticket: Ticket): Result<Ticket, RepositoryError>;
  get(id: string): Result<Ticket, RepositoryError>;
  list(): Result<TicketList, RepositoryError>;
}

const EXTENSION = '.json';

function failure(code: RepositoryErrorCode, message: string, issues?: readonly ValidationIssue[]) {
  return { ok: false as const, error: { code, message, ...(issues ? { issues } : {}) } };
}

function describe(error: unknown): string {
  const code = fsErrorCode(error);
  const text = error instanceof Error ? error.message : String(error);
  return code !== undefined && !text.includes(code) ? `${code}: ${text}` : text;
}

/**
 * Stores each ticket as `<ticketsDir>/<id>.json`.
 *
 * All file access goes through {@link FileStoragePort}, so the repository is
 * unit-tested against an in-memory filesystem. File names are derived only
 * from validated IDs and resolved with `resolveWithin`, so nothing can be
 * written outside the tickets directory.
 */
export class FileTicketRepository implements TicketRepository {
  constructor(
    private readonly fs: FileStoragePort,
    private readonly ticketsDir: string,
  ) {}

  private fileFor(id: string): string {
    return resolveWithin(this.ticketsDir, `${id}${EXTENSION}`);
  }

  save(ticket: Ticket): Result<Ticket, RepositoryError> {
    const validation = validateTicket(ticket);
    if (!validation.ok) {
      return failure('invalid_ticket', 'Ticket failed validation and was not saved.', validation.error);
    }
    const file = this.fileFor(ticket.id);
    try {
      if (this.fs.exists(file)) {
        return failure('duplicate', `Ticket ${ticket.id} already exists; it was not overwritten.`);
      }
      // Exclusive create: if another writer got there between exists() and
      // now, this fails with EEXIST instead of overwriting.
      this.fs.writeTextFileExclusive(file, `${JSON.stringify(ticket, null, 2)}\n`);
    } catch (error) {
      if (fsErrorCode(error) === 'EEXIST') {
        return failure('duplicate', `Ticket ${ticket.id} already exists; it was not overwritten.`);
      }
      return failure('io', `Could not save ticket ${ticket.id}: ${describe(error)}`);
    }
    return { ok: true, value: ticket };
  }

  get(id: string): Result<Ticket, RepositoryError> {
    if (!isTicketId(id)) {
      return failure('invalid_id', `"${id}" is not a valid ticket ID.`);
    }
    const loaded = this.load(this.fileFor(id));
    if (loaded.ok && loaded.value.id !== id) {
      return failure('corrupt', `File for ticket ${id} contains ticket ${loaded.value.id}.`);
    }
    return loaded;
  }

  list(): Result<TicketList, RepositoryError> {
    let names: string[];
    try {
      names = this.fs.listFiles(this.ticketsDir);
    } catch (error) {
      if (fsErrorCode(error) === 'ENOENT') return { ok: true, value: { tickets: [], skipped: [] } };
      return failure('io', `Could not list tickets in ${this.ticketsDir}: ${describe(error)}`);
    }

    const tickets: Ticket[] = [];
    const skipped: SkippedTicketFile[] = [];
    // Only files named like tickets; other files (README, .gitkeep) are ignored.
    const candidates = names
      .filter((n) => n.endsWith(EXTENSION) && isTicketId(n.slice(0, -EXTENSION.length)))
      .sort();
    for (const name of candidates) {
      const loaded = this.load(path.join(this.ticketsDir, name));
      if (!loaded.ok) {
        skipped.push({ file: name, reason: loaded.error.message });
      } else if (`${loaded.value.id}${EXTENSION}` !== name) {
        skipped.push({ file: name, reason: `contains ticket ${loaded.value.id}` });
      } else {
        tickets.push(loaded.value);
      }
    }
    // Defensive: file names are unique, but report it rather than hide it.
    for (const id of findDuplicateTicketIds(tickets)) {
      skipped.push({ file: `${id}${EXTENSION}`, reason: 'duplicate ticket ID' });
    }
    tickets.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    return { ok: true, value: { tickets, skipped } };
  }

  private load(file: string): Result<Ticket, RepositoryError> {
    let raw: string;
    try {
      // Stored tickets hold at most MAX_TICKET_LENGTH characters of description
      // plus parsed data, so a generous multiple of the input cap is a safe ceiling.
      if (this.fs.fileSize(file) > maxTicketFileBytes() * 4) {
        return failure('corrupt', `${path.basename(file)} is too large to be a ticket.`);
      }
      raw = this.fs.readTextFile(file);
    } catch (error) {
      if (fsErrorCode(error) === 'ENOENT') {
        return failure('not_found', `Ticket ${path.basename(file, EXTENSION)} was not found.`);
      }
      return failure('io', `Could not read ${path.basename(file)}: ${describe(error)}`);
    }
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      return failure('corrupt', `${path.basename(file)} is not valid JSON.`);
    }
    const validation = validateTicket(data);
    if (!validation.ok) {
      return failure('corrupt', `${path.basename(file)} is not a valid ticket.`, validation.error);
    }
    return { ok: true, value: validation.value };
  }
}
