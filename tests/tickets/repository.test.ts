import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FileTicketRepository } from '../../src/factory/tickets/repository.js';
import { MemoryFileStorage, fsError } from '../support/fakes.js';
import { makeTicket } from '../support/tickets.js';

const DIR = path.resolve('/virtual/factory/tickets');

function setup() {
  const fs = new MemoryFileStorage([DIR]);
  return { fs, repo: new FileTicketRepository(fs, DIR) };
}

describe('FileTicketRepository.save', () => {
  it('stores a ticket as pretty JSON at <ticketsDir>/<id>.json', () => {
    const { fs, repo } = setup();
    const ticket = makeTicket();
    expect(repo.save(ticket)).toEqual({ ok: true, value: ticket });
    const stored = fs.files.get(path.join(DIR, `${ticket.id}.json`));
    expect(stored).toBe(`${JSON.stringify(ticket, null, 2)}\n`);
  });

  it('preserves the original description exactly through a save/get round trip', () => {
    const { repo } = setup();
    const description = '  Ünïcödé “quotes”\r\n\ttabs\n\n- item with trailing space \n';
    const ticket = makeTicket({ description });
    repo.save(ticket);
    const loaded = repo.get(ticket.id);
    expect(loaded.ok && loaded.value.description).toBe(description);
  });

  it('refuses to overwrite an existing ticket', () => {
    const { fs, repo } = setup();
    const ticket = makeTicket();
    repo.save(ticket);
    const result = repo.save({ ...ticket, title: 'Changed' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('duplicate');
    // Original content untouched.
    expect(fs.files.get(path.join(DIR, `${ticket.id}.json`))).toContain('"title": "Add CSV export"');
  });

  it('reports a duplicate when the file appears between the check and the write (race)', () => {
    const { fs, repo } = setup();
    fs.failOn('writeTextFileExclusive', fsError('EEXIST'));
    const result = repo.save(makeTicket());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('duplicate');
  });

  it('refuses to save an invalid ticket and lists the problems', () => {
    const { fs, repo } = setup();
    const result = repo.save(makeTicket({ status: 'bogus', title: '' }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('invalid_ticket');
      expect(result.error.issues?.map((i) => i.path)).toEqual(['title', 'status']);
    }
    expect(fs.files.size).toBe(0);
  });

  it('never writes outside the tickets directory, even for a crafted ID', () => {
    const { fs, repo } = setup();
    const result = repo.save(makeTicket({ id: '../../escape' }));
    expect(result.ok).toBe(false);
    expect(fs.files.size).toBe(0);
  });

  it.each([
    ['EACCES', 'permission denied'],
    ['ENOSPC', 'disk full'],
    ['ENOENT', 'missing tickets directory'],
  ])('reports a filesystem error (%s: %s) as an io error', (code) => {
    const { fs, repo } = setup();
    fs.failOn('writeTextFileExclusive', fsError(code));
    const result = repo.save(makeTicket());
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('io');
      expect(result.error.message).toContain(code);
    }
  });

  it('reports an error from the existence check as an io error', () => {
    const { fs, repo } = setup();
    fs.failOn('exists', fsError('EACCES'));
    const result = repo.save(makeTicket());
    expect(!result.ok && result.error.code).toBe('io');
  });

  it('reports an io error when the tickets directory does not exist', () => {
    const fs = new MemoryFileStorage();
    const result = new FileTicketRepository(fs, DIR).save(makeTicket());
    expect(!result.ok && result.error.code).toBe('io');
  });
});

describe('FileTicketRepository.get', () => {
  it('retrieves a saved ticket by ID', () => {
    const { repo } = setup();
    const ticket = makeTicket();
    repo.save(ticket);
    expect(repo.get(ticket.id)).toEqual({ ok: true, value: ticket });
  });

  it('returns not_found for a missing ticket', () => {
    const { repo } = setup();
    const result = repo.get('T-20261205-000000000999');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('not_found');
      expect(result.error.message).toContain('T-20261205-000000000999');
    }
  });

  it.each(['', 'nope', '../../etc/passwd', 'T-20261205-0123456789AB'])(
    'returns invalid_id for %j without touching the filesystem',
    (id) => {
      const { fs, repo } = setup();
      fs.failOn('readTextFile', new Error('should not be called'));
      fs.failOn('fileSize', new Error('should not be called'));
      const result = repo.get(id);
      expect(!result.ok && result.error.code).toBe('invalid_id');
    },
  );

  it('returns corrupt for a file that is not JSON', () => {
    const { fs, repo } = setup();
    const id = 'T-20261205-00000000abcd';
    fs.seed(path.join(DIR, `${id}.json`), '{ not json');
    const result = repo.get(id);
    expect(!result.ok && result.error.code).toBe('corrupt');
  });

  it('returns corrupt, with validation issues, for JSON that is not a valid ticket', () => {
    const { fs, repo } = setup();
    const ticket = makeTicket();
    fs.seed(path.join(DIR, `${ticket.id}.json`), JSON.stringify({ ...ticket, status: 'weird' }));
    const result = repo.get(ticket.id);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('corrupt');
      expect(result.error.issues?.map((i) => i.path)).toEqual(['status']);
    }
  });

  it('returns corrupt when the file holds a different ticket ID', () => {
    const { fs, repo } = setup();
    const ticket = makeTicket();
    const otherId = 'T-20261205-0000000fffff';
    fs.seed(path.join(DIR, `${otherId}.json`), JSON.stringify(ticket));
    const result = repo.get(otherId);
    expect(!result.ok && result.error.code).toBe('corrupt');
  });

  it('refuses to read an oversized file', () => {
    const { fs, repo } = setup();
    const id = 'T-20261205-00000000beef';
    fs.seed(path.join(DIR, `${id}.json`), 'x'.repeat(1_200_001));
    fs.failOn('readTextFile', new Error('should not be read'));
    const result = repo.get(id);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toMatch(/too large/);
  });

  it('reports a read error as an io error', () => {
    const { fs, repo } = setup();
    const ticket = makeTicket();
    repo.save(ticket);
    fs.failOn('readTextFile', fsError('EIO'));
    const result = repo.get(ticket.id);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('io');
      expect(result.error.message).toContain('EIO');
    }
  });
});

describe('FileTicketRepository.list', () => {
  it('returns an empty list for an empty directory', () => {
    expect(setup().repo.list()).toEqual({ ok: true, value: { tickets: [], skipped: [] } });
  });

  it('returns an empty list when the tickets directory does not exist yet', () => {
    const repo = new FileTicketRepository(new MemoryFileStorage(), DIR);
    expect(repo.list()).toEqual({ ok: true, value: { tickets: [], skipped: [] } });
  });

  it('lists tickets oldest first, ties broken by ID', () => {
    const { repo } = setup();
    const late = makeTicket({ createdAt: '2026-12-06T00:00:00.000Z' });
    const early = makeTicket({ createdAt: '2026-12-04T00:00:00.000Z' });
    const sameTimeB = makeTicket();
    const sameTimeA = { ...makeTicket(), id: 'T-20261205-000000000000' };
    for (const t of [late, early, sameTimeB, sameTimeA]) repo.save(t);
    const listed = repo.list();
    expect(listed.ok && listed.value.tickets.map((t) => t.id)).toEqual([
      early.id,
      sameTimeA.id,
      sameTimeB.id,
      late.id,
    ]);
  });

  it('ignores files that are not ticket files', () => {
    const { fs, repo } = setup();
    fs.seed(path.join(DIR, '.gitkeep'), '');
    fs.seed(path.join(DIR, 'README.md'), '# notes');
    fs.seed(path.join(DIR, 'notes.json'), '{}');
    const listed = repo.list();
    expect(listed).toEqual({ ok: true, value: { tickets: [], skipped: [] } });
  });

  it('skips corrupt and mismatched files but still lists the good ones', () => {
    const { fs, repo } = setup();
    const good = makeTicket();
    repo.save(good);
    fs.seed(path.join(DIR, 'T-20261205-00000000dead.json'), 'garbage');
    fs.seed(path.join(DIR, 'T-20261205-00000000feed.json'), JSON.stringify(makeTicket()));
    const listed = repo.list();
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.value.tickets.map((t) => t.id)).toEqual([good.id]);
    expect(listed.value.skipped.map((s) => s.file)).toEqual([
      'T-20261205-00000000dead.json',
      'T-20261205-00000000feed.json',
    ]);
  });

  it('reports a listing error as an io error', () => {
    const { fs, repo } = setup();
    fs.failOn('listFiles', fsError('EACCES'));
    const result = repo.list();
    expect(!result.ok && result.error.code).toBe('io');
  });

  it('skips (rather than fails on) a ticket file that cannot be read', () => {
    const { fs, repo } = setup();
    repo.save(makeTicket());
    fs.failOn('readTextFile', fsError('EIO'));
    const listed = repo.list();
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      expect(listed.value.tickets).toEqual([]);
      expect(listed.value.skipped[0]?.reason).toContain('EIO');
    }
  });
});
