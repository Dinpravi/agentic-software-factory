import type { ClockPort } from '../../adapters/clock.js';
import type { RandomPort } from '../../adapters/random.js';

/**
 * Ticket IDs look like `T-20261205-3f9a1c0b7e42`: the UTC creation date plus
 * 48 random bits as 12 lowercase hex characters.
 *
 * The strict pattern matters for safety: IDs become file names, so anything
 * that does not match (path separators, "..", etc.) is rejected everywhere.
 */
export const TICKET_ID_PATTERN = /^T-\d{8}-[0-9a-f]{12}$/;

const RANDOM_BYTES = 6;

export function isTicketId(value: unknown): value is string {
  return typeof value === 'string' && TICKET_ID_PATTERN.test(value);
}

export interface TicketIdGeneratorDeps {
  readonly clock: ClockPort;
  readonly random: RandomPort;
}

export type TicketIdGenerator = () => string;

function utcDateStamp(date: Date): string {
  const y = date.getUTCFullYear().toString().padStart(4, '0');
  const m = (date.getUTCMonth() + 1).toString().padStart(2, '0');
  const d = date.getUTCDate().toString().padStart(2, '0');
  return `${y}${m}${d}`;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Creates an ID generator. Collisions are avoided in two layers:
 * 48 random bits per day make a clash very unlikely, and the generator never
 * returns the same ID twice in a process. Clashes with IDs already stored on
 * disk are caught by the repository, which refuses to overwrite.
 */
export function createTicketIdGenerator(
  deps: TicketIdGeneratorDeps,
  maxAttempts = 10,
): TicketIdGenerator {
  const issued = new Set<string>();
  return () => {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const bytes = deps.random.bytes(RANDOM_BYTES);
      if (bytes.length !== RANDOM_BYTES) {
        throw new Error(`Random source returned ${bytes.length} bytes, expected ${RANDOM_BYTES}`);
      }
      const id = `T-${utcDateStamp(deps.clock.now())}-${toHex(bytes)}`;
      if (!issued.has(id)) {
        issued.add(id);
        return id;
      }
    }
    throw new Error(`Could not generate a unique ticket ID after ${maxAttempts} attempts`);
  };
}
