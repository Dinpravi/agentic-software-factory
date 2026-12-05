import { describe, expect, it } from 'vitest';
import {
  findDuplicateTicketIds,
  formatValidationIssues,
  isIsoTimestamp,
  isTicketStatus,
  validateTicket,
} from '../../src/factory/tickets/validation.js';
import { MAX_TICKET_LENGTH } from '../../src/factory/tickets/input.js';
import { TICKET_STATUSES } from '../../src/types/index.js';
import { makeTicket } from '../support/tickets.js';

function issuePaths(value: unknown): string[] {
  const result = validateTicket(value);
  return result.ok ? [] : result.error.map((i) => i.path);
}

describe('validateTicket', () => {
  it('accepts a valid ticket', () => {
    const ticket = makeTicket();
    expect(validateTicket(ticket)).toEqual({ ok: true, value: ticket });
  });

  it('accepts optional classification metadata', () => {
    const ticket = makeTicket({ classification: { category: 'feature', labels: ['ui'], source: 'manual' } });
    expect(validateTicket(ticket).ok).toBe(true);
  });

  it('accepts a ticket with no requirements', () => {
    const ticket = makeTicket({
      requirements: [],
      status: 'needs_clarification',
      clarification: { required: true, reasons: [{ code: 'no_requirements', message: 'none found' }] },
    });
    expect(validateTicket(ticket).ok).toBe(true);
  });

  it.each([null, undefined, 'ticket', 42, []])('rejects a non-object %j', (value) => {
    expect(issuePaths(value)).toEqual(['']);
  });

  it.each([
    ['id', { id: undefined }],
    ['id', { id: '../etc/passwd' }],
    ['title', { title: '' }],
    ['title', { title: '   ' }],
    ['title', { title: 'x'.repeat(201) }],
    ['titleSource', { titleSource: 'guessed' }],
    ['description', { description: '' }],
    ['description', { description: 'x'.repeat(MAX_TICKET_LENGTH + 1) }],
    ['status', { status: 'open' }],
    ['status', { status: undefined }],
    ['createdAt', { createdAt: 'yesterday' }],
    ['createdAt', { createdAt: '2026-13-45T00:00:00.000Z' }],
    ['createdAt', { createdAt: '2026-12-05' }],
    ['createdAt', { createdAt: '2026-12-05T09:30:00+01:00' }],
    ['createdAt', { createdAt: 1764927000000 }],
    ['schemaVersion', { schemaVersion: 2 }],
    ['requirements', { requirements: 'R1' }],
    ['clarification', { clarification: null }],
    ['classification', { classification: 'feature' }],
  ])('reports %s for %j', (path, overrides) => {
    expect(issuePaths(makeTicket(overrides))).toContain(path);
  });

  it('validates each requirement', () => {
    const paths = issuePaths(
      makeTicket({
        requirements: [
          { id: 'R1', text: 'ok', line: 1, source: 'list' },
          { id: 'R1', text: 'dup', line: 2, source: 'list' },
          { id: 'X', text: '', line: 0, source: 'guess' },
          { id: 'R4', text: 'orphan', line: 3, source: 'list', parentId: 'R9' },
          { id: 'R5', text: 'self', line: 3, source: 'list', parentId: 'R5' },
          'not an object',
        ],
      }),
    );
    expect(paths).toEqual([
      'requirements[1].id',
      'requirements[2].id',
      'requirements[2].text',
      'requirements[2].line',
      'requirements[2].source',
      'requirements[3].parentId',
      'requirements[4].parentId',
      'requirements[5]',
    ]);
  });

  it('requires clarification.required to agree with the reasons', () => {
    expect(issuePaths(makeTicket({ clarification: { required: true, reasons: [] } }))).toEqual([
      'clarification.required',
    ]);
    expect(
      issuePaths(makeTicket({ clarification: { required: false, reasons: [{ code: 'too_short', message: 'x' }] } })),
    ).toEqual(['clarification.required']);
  });

  it('validates clarification reasons', () => {
    const paths = issuePaths(
      makeTicket({
        clarification: { required: true, reasons: [{ code: 'bogus', message: '', lines: [0] }] },
      }),
    );
    expect(paths).toEqual([
      'clarification.reasons[0].code',
      'clarification.reasons[0].message',
      'clarification.reasons[0].lines',
    ]);
  });

  it('validates classification fields', () => {
    expect(issuePaths(makeTicket({ classification: { category: '', labels: ['ok', ''] } }))).toEqual([
      'classification.category',
      'classification.labels',
    ]);
  });

  it('reports every problem at once', () => {
    expect(issuePaths(makeTicket({ id: 'bad', title: '', status: 'nope', createdAt: 'never' }))).toEqual([
      'id',
      'title',
      'status',
      'createdAt',
    ]);
  });

  it('honours a custom maximum description length', () => {
    expect(validateTicket(makeTicket({ description: 'x'.repeat(50) }), { maxLength: 10 }).ok).toBe(false);
  });
});

describe('field helpers', () => {
  it.each(TICKET_STATUSES)('accepts status %s', (s) => {
    expect(isTicketStatus(s)).toBe(true);
  });

  it.each(['NEW', 'open', '', null])('rejects status %j', (s) => {
    expect(isTicketStatus(s)).toBe(false);
  });

  it('accepts only canonical UTC ISO timestamps', () => {
    expect(isIsoTimestamp('2026-12-05T09:30:00.000Z')).toBe(true);
    expect(isIsoTimestamp('2026-12-05T09:30:00Z')).toBe(false);
    expect(isIsoTimestamp('2026-02-30T00:00:00.000Z')).toBe(false);
    expect(isIsoTimestamp('')).toBe(false);
  });
});

describe('findDuplicateTicketIds', () => {
  it('returns nothing when IDs are unique', () => {
    expect(findDuplicateTicketIds([{ id: 'a' }, { id: 'b' }])).toEqual([]);
  });

  it('reports each duplicated ID once', () => {
    expect(findDuplicateTicketIds([{ id: 'a' }, { id: 'b' }, { id: 'a' }, { id: 'a' }, { id: 'b' }])).toEqual([
      'a',
      'b',
    ]);
  });
});

describe('formatValidationIssues', () => {
  it('renders one line per issue', () => {
    expect(
      formatValidationIssues([
        { path: '', message: 'ticket must be an object' },
        { path: 'title', message: 'is required' },
      ]),
    ).toBe('(root): ticket must be an object\ntitle: is required');
  });
});
