import { describe, expect, it } from 'vitest';
import {
  MAX_TICKET_LENGTH,
  acceptTicketInput,
  maxTicketFileBytes,
} from '../../src/factory/tickets/input.js';

describe('acceptTicketInput', () => {
  it('accepts normal text and returns it unchanged, including surrounding whitespace', () => {
    const raw = '\n  Add login page\r\n- must use OAuth \t\n\n';
    expect(acceptTicketInput(raw)).toEqual({ ok: true, value: raw });
  });

  it('rejects empty input', () => {
    const result = acceptTicketInput('');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('empty');
  });

  it.each([' ', '\n\n', '\t \r\n ', '  '])('rejects whitespace-only input %j', (raw) => {
    const result = acceptTicketInput(raw);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('empty');
  });

  it.each([undefined, null, 42, {}, ['text'], Buffer.from('text')])(
    'rejects non-string input %#',
    (raw) => {
      const result = acceptTicketInput(raw);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('not_text');
    },
  );

  it('accepts input of exactly the maximum length', () => {
    expect(acceptTicketInput('a'.repeat(MAX_TICKET_LENGTH)).ok).toBe(true);
  });

  it('rejects input one character over the maximum length', () => {
    const result = acceptTicketInput('a'.repeat(MAX_TICKET_LENGTH + 1));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('too_long');
      expect(result.error.message).toContain(String(MAX_TICKET_LENGTH));
    }
  });

  it('checks length before emptiness, so huge whitespace input is rejected as too long', () => {
    const result = acceptTicketInput(' '.repeat(MAX_TICKET_LENGTH + 1));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('too_long');
  });

  it('honours a custom maximum length', () => {
    expect(acceptTicketInput('abcdef', { maxLength: 5 }).ok).toBe(false);
    expect(acceptTicketInput('abcde', { maxLength: 5 }).ok).toBe(true);
  });

  it('rejects text containing NUL bytes', () => {
    const result = acceptTicketInput('Title\u0000binary');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('binary');
  });

  it('accepts non-ASCII text', () => {
    expect(acceptTicketInput('Ünïcödé ticket — 日本語 ✓').ok).toBe(true);
  });

  it('sizes the file pre-check so any file within the length limit is allowed', () => {
    // Worst case: every UTF-16 code unit encodes to 3 UTF-8 bytes.
    const worst = '日'.repeat(MAX_TICKET_LENGTH);
    expect(Buffer.byteLength(worst, 'utf8')).toBeLessThanOrEqual(maxTicketFileBytes());
  });
});
