import { describe, expect, it } from 'vitest';
import {
  TICKET_ID_PATTERN,
  createTicketIdGenerator,
  isTicketId,
} from '../../src/factory/tickets/id.js';
import { fixedClock, sequenceRandom } from '../support/fakes.js';

describe('createTicketIdGenerator', () => {
  it('builds IDs from the UTC date and random bytes', () => {
    const next = createTicketIdGenerator({
      clock: fixedClock('2026-12-05T23:59:59.000Z'),
      random: sequenceRandom([0x00, 0x01, 0xab, 0xcd, 0xef, 0xff]),
    });
    expect(next()).toBe('T-20261205-0001abcdefff');
  });

  it('uses the UTC date, not the local date', () => {
    const next = createTicketIdGenerator({
      clock: fixedClock('2027-01-01T00:30:00.000Z'),
      random: sequenceRandom([1, 2, 3, 4, 5, 6]),
    });
    expect(next()).toMatch(/^T-20270101-/);
  });

  it('produces IDs that match the ticket ID pattern', () => {
    const next = createTicketIdGenerator({ clock: fixedClock(), random: sequenceRandom() });
    for (let i = 0; i < 100; i++) expect(next()).toMatch(TICKET_ID_PATTERN);
  });

  it('never returns the same ID twice, even if the random source repeats', () => {
    const same = [9, 9, 9, 9, 9, 9];
    const next = createTicketIdGenerator({
      clock: fixedClock(),
      random: sequenceRandom(same, same, same, [1, 1, 1, 1, 1, 1]),
    });
    const first = next();
    const second = next();
    expect(second).not.toBe(first);
    expect(second).toBe('T-20261205-010101010101');
  });

  it('throws if a unique ID cannot be produced within the attempt limit', () => {
    const next = createTicketIdGenerator({ clock: fixedClock(), random: { bytes: () => new Uint8Array(6) } }, 3);
    next();
    expect(() => next()).toThrow(/unique ticket ID after 3 attempts/);
  });

  it('rejects a random source that returns the wrong number of bytes', () => {
    const next = createTicketIdGenerator({ clock: fixedClock(), random: { bytes: () => new Uint8Array(2) } });
    expect(() => next()).toThrow(/expected 6/);
  });

  it('generates 10,000 distinct IDs from a counting source', () => {
    const next = createTicketIdGenerator({ clock: fixedClock(), random: sequenceRandom() });
    const ids = new Set(Array.from({ length: 10_000 }, () => next()));
    expect(ids.size).toBe(10_000);
  });

  it('keeps separate generators independent', () => {
    const a = createTicketIdGenerator({ clock: fixedClock(), random: sequenceRandom([1, 1, 1, 1, 1, 1]) });
    const b = createTicketIdGenerator({ clock: fixedClock(), random: sequenceRandom([1, 1, 1, 1, 1, 1]) });
    // Same inputs, same ID: uniqueness across processes is the repository's job.
    expect(a()).toBe(b());
  });
});

describe('isTicketId', () => {
  it.each(['T-20261205-0123456789ab'])('accepts %s', (id) => {
    expect(isTicketId(id)).toBe(true);
  });

  it.each([
    '',
    'T-20261205-0123456789AB', // uppercase hex
    'T-2026125-0123456789ab', // short date
    'T-20261205-0123456789a', // short random part
    'T-20261205-0123456789ab.json',
    '../T-20261205-0123456789ab',
    'T-20261205-0123456789ab/..',
    ' T-20261205-0123456789ab',
    42,
    null,
  ])('rejects %j', (id) => {
    expect(isTicketId(id)).toBe(false);
  });
});
