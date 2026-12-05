import type { Result } from '../../types/index.js';

/**
 * Maximum ticket size in UTF-16 code units (JavaScript string length).
 * 100k characters is far beyond any real ticket, but small enough that
 * parsing and storage stay fast and memory-safe.
 */
export const MAX_TICKET_LENGTH = 100_000;

/**
 * Upper bound on the UTF-8 byte size of a ticket file that could still fit in
 * {@link MAX_TICKET_LENGTH}: one UTF-16 code unit is at most 3 UTF-8 bytes.
 * Files larger than this are rejected without being read.
 */
export function maxTicketFileBytes(maxLength = MAX_TICKET_LENGTH): number {
  return maxLength * 3;
}

export type TicketInputErrorCode = 'not_text' | 'empty' | 'too_long' | 'binary';

export interface TicketInputError {
  readonly code: TicketInputErrorCode;
  readonly message: string;
}

export interface TicketInputOptions {
  readonly maxLength?: number;
}

/**
 * Accepts raw ticket input and returns it unchanged if it is usable text.
 *
 * The returned string is the original input, byte-for-byte: no trimming or
 * newline normalisation, so the description can be preserved exactly. The
 * length check comes first, so oversized input is rejected before any other
 * work is done on it.
 */
export function acceptTicketInput(
  raw: unknown,
  options: TicketInputOptions = {},
): Result<string, TicketInputError> {
  const maxLength = options.maxLength ?? MAX_TICKET_LENGTH;

  if (typeof raw !== 'string') {
    return { ok: false, error: { code: 'not_text', message: 'Ticket input must be text.' } };
  }
  if (raw.length > maxLength) {
    return {
      ok: false,
      error: {
        code: 'too_long',
        message: `Ticket is ${raw.length} characters; the maximum is ${maxLength}.`,
      },
    };
  }
  if (raw.trim() === '') {
    return {
      ok: false,
      error: { code: 'empty', message: 'Ticket is empty or contains only whitespace.' },
    };
  }
  if (raw.includes('\u0000')) {
    return {
      ok: false,
      error: { code: 'binary', message: 'Ticket contains NUL bytes; plain text is required.' },
    };
  }
  return { ok: true, value: raw };
}
