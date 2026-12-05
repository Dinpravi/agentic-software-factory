import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTicketIdGenerator } from '../../src/factory/tickets/id.js';
import { createTicket, describeIngestError, ingestTicket } from '../../src/factory/tickets/ingest.js';
import { MAX_TICKET_LENGTH } from '../../src/factory/tickets/input.js';
import { FileTicketRepository, type TicketRepository } from '../../src/factory/tickets/repository.js';
import { MemoryFileStorage, fixedClock, fsError, sequenceRandom } from '../support/fakes.js';

const DIR = path.resolve('/virtual/factory/tickets');

function setup(random = sequenceRandom()) {
  const fs = new MemoryFileStorage([DIR]);
  const clock = fixedClock('2026-12-05T09:30:00.000Z');
  const repository = new FileTicketRepository(fs, DIR);
  return { fs, repository, deps: { clock, repository, generateId: createTicketIdGenerator({ clock, random }) } };
}

const TICKET = 'Add CSV export\n\nRequirements:\n- Export filtered rows\n- Use UTF-8';

describe('description preservation', () => {
  it('stores the original text byte-for-byte when numbered sections are parsed', () => {
    const { deps, repository } = setup();
    const text =
      '﻿Ticket 2\r\n\r\n1. Ticket Input  \r\n\r\n* Accept text\t\r\n\r\n2. Ticket Output:\r\n\r\n  * Print JSON\r\n\r\n';
    const saved = ingestTicket(text, deps);
    if (!saved.ok) throw new Error('ingest failed');
    expect(saved.value.requirements.map((r) => r.section)).toEqual(['Ticket Input', 'Ticket Output']);
    expect(saved.value.description).toBe(text);
    const loaded = repository.get(saved.value.id);
    expect(loaded.ok && loaded.value.description).toBe(text);
  });
});

describe('createTicket', () => {
  it('builds a complete, valid ticket from plain text', () => {
    const { deps } = setup(sequenceRandom([1, 2, 3, 4, 5, 6]));
    const result = createTicket(TICKET, deps);
    expect(result).toEqual({
      ok: true,
      value: {
        schemaVersion: 1,
        id: 'T-20261205-010203040506',
        title: 'Add CSV export',
        titleSource: 'first_line',
        description: TICKET,
        requirements: [
          { id: 'R1', text: 'Export filtered rows', line: 4, source: 'list', section: 'Requirements' },
          { id: 'R2', text: 'Use UTF-8', line: 5, source: 'list', section: 'Requirements' },
        ],
        status: 'new',
        createdAt: '2026-12-05T09:30:00.000Z',
        clarification: { required: false, reasons: [] },
      },
    });
  });

  it('sets status needs_clarification for ambiguous tickets and keeps the text', () => {
    const { deps } = setup();
    const result = createTicket('login broken??', deps);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.status).toBe('needs_clarification');
    expect(result.value.description).toBe('login broken??');
    expect(result.value.requirements).toEqual([]);
  });

  it('does not set classification metadata (no built-in categories)', () => {
    const { deps } = setup();
    const result = createTicket(TICKET, deps);
    expect(result.ok && 'classification' in result.value).toBe(false);
  });

  it.each([
    ['empty', ''],
    ['whitespace-only', ' \n\t '],
    ['too_long', 'x'.repeat(MAX_TICKET_LENGTH + 1)],
  ])('rejects %s input at the input stage', (code, raw) => {
    const { deps } = setup();
    const result = createTicket(raw, deps);
    expect(result.ok).toBe(false);
    if (!result.ok && result.error.stage === 'input') {
      expect(result.error.error.code).toBe(code === 'whitespace-only' ? 'empty' : code);
    } else {
      expect.fail('expected an input-stage error');
    }
  });

  it('rejects a ticket whose generated data fails validation', () => {
    const { deps } = setup();
    const result = createTicket(TICKET, { ...deps, generateId: () => 'not-an-id' });
    expect(result.ok).toBe(false);
    if (!result.ok && result.error.stage === 'validation') {
      expect(result.error.issues.map((i) => i.path)).toEqual(['id']);
    } else {
      expect.fail('expected a validation-stage error');
    }
  });
});

describe('ingestTicket', () => {
  it('creates, saves and makes the ticket retrievable', () => {
    const { repository, deps } = setup();
    const result = ingestTicket(TICKET, deps);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(repository.get(result.value.id)).toEqual({ ok: true, value: result.value });
  });

  it('gives each ingested ticket a unique ID', () => {
    const { repository, deps } = setup();
    for (let i = 0; i < 20; i++) expect(ingestTicket(TICKET, deps).ok).toBe(true);
    const listed = repository.list();
    expect(listed.ok && new Set(listed.value.tickets.map((t) => t.id)).size).toBe(20);
  });

  it('retries with a new ID when the generated ID already exists in storage', () => {
    // A fresh generator in a "new process" repeats an ID that is already on disk.
    const same = [7, 7, 7, 7, 7, 7];
    const first = setup(sequenceRandom(same));
    expect(ingestTicket(TICKET, first.deps).ok).toBe(true);

    const clock = first.deps.clock;
    const second = ingestTicket(TICKET, {
      clock,
      repository: first.repository,
      generateId: createTicketIdGenerator({ clock, random: sequenceRandom(same, [8, 8, 8, 8, 8, 8]) }),
    });
    expect(second.ok && second.value.id).toBe('T-20261205-080808080808');
    const listed = first.repository.list();
    expect(listed.ok && listed.value.tickets.length).toBe(2);
  });

  it('gives up after repeated ID collisions instead of overwriting', () => {
    const alwaysDuplicate: TicketRepository = {
      save: () => ({ ok: false, error: { code: 'duplicate', message: 'exists' } }),
      get: () => ({ ok: false, error: { code: 'not_found', message: 'missing' } }),
      list: () => ({ ok: true, value: { tickets: [], skipped: [] } }),
    };
    const { deps } = setup();
    const result = ingestTicket(TICKET, { ...deps, repository: alwaysDuplicate });
    expect(result.ok).toBe(false);
    if (!result.ok && result.error.stage === 'storage') expect(result.error.error.code).toBe('duplicate');
    else expect.fail('expected a storage-stage error');
  });

  it('reports filesystem errors at the storage stage', () => {
    const { fs, deps } = setup();
    fs.failOn('writeTextFileExclusive', fsError('ENOSPC'));
    const result = ingestTicket(TICKET, deps);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(describeIngestError(result.error)).toMatch(/could not be stored.*ENOSPC/);
  });

  it('does not store anything when input is rejected', () => {
    const { fs, deps } = setup();
    expect(ingestTicket('   ', deps).ok).toBe(false);
    expect(fs.files.size).toBe(0);
  });
});

describe('describeIngestError', () => {
  it('describes each stage', () => {
    expect(describeIngestError({ stage: 'input', error: { code: 'empty', message: 'Ticket is empty.' } })).toBe(
      'Ticket rejected: Ticket is empty.',
    );
    expect(describeIngestError({ stage: 'validation', issues: [{ path: 'id', message: 'bad' }] })).toContain('id: bad');
  });
});
