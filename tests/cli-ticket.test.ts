import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli, type CliContext } from '../src/cli/run.js';
import type { Ticket } from '../src/types/index.js';
import { noProcessRunner } from './support/process.js';
import { noExecutionDeps, noValidationDeps } from './support/workspace.js';
import { MemoryFileStorage, fixedClock, fsError, sequenceRandom } from './support/fakes.js';
import { DEMO_1_TICKET } from './support/tickets.js';

const ROOT = path.resolve('/virtual/factory');
const TICKETS = path.join(ROOT, 'tickets');
const INBOX = path.resolve('/virtual/inbox');

function makeContext(env: Record<string, string> = {}) {
  const storage = new MemoryFileStorage([TICKETS, INBOX]);
  const out: string[] = [];
  const err: string[] = [];
  const ctx: CliContext = {
    rootDir: ROOT,
    cwd: INBOX,
    env,
    deps: { fs: { isDirectory: () => true, isWritable: () => true }, runtime: { nodeVersion: '24.0.0' } },
    tickets: { storage, clock: fixedClock(), random: sequenceRandom([0xa1, 0xb2, 0xc3, 0xd4, 0xe5, 0xf6]) },
    planning: { storage, clock: fixedClock(), processRunner: noProcessRunner(), claudeWorkDir: '/virtual/tmp' },
    execution: noExecutionDeps(),
    validation: noValidationDeps(),
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
  };
  return { ctx, storage, out, err };
}

const TEXT = 'Add CSV export\n\n- Export filtered rows\n- Use UTF-8\n';
const ID = 'T-20261205-a1b2c3d4e5f6';

describe('factory ticket add', () => {
  it('parses a file (relative to cwd), stores it and prints a summary', () => {
    const { ctx, storage, out } = makeContext();
    storage.seed(path.join(INBOX, 'export.txt'), TEXT);
    expect(runCli(['ticket', 'add', 'export.txt'], ctx)).toBe(0);
    expect(out.join('\n')).toContain(`Saved ${ID}  [new]  Add CSV export`);
    expect(storage.files.has(path.join(TICKETS, `${ID}.json`))).toBe(true);
  });

  it('lists requirements and acceptance criteria separately (Demo 1 regression)', () => {
    const { ctx, storage, out } = makeContext();
    storage.seed(path.join(INBOX, 'demo.txt'), DEMO_1_TICKET);
    expect(runCli(['ticket', 'add', 'demo.txt'], ctx)).toBe(0);
    const text = out.join('\n');
    expect(text).toContain('Requirements:\n  R1 (line 5): Create a professional homepage.\n  R2 (line 6): Add a hero section.\n  R3 (line 7): Display three featured products.\nAcceptance criteria:\n  AC1 (line 11): Homepage renders successfully.\n  AC2 (line 12): Navigation links work.\n  AC3 (line 13): Three featured products are displayed.');
    expect(text).not.toContain('R4');
    const stored = JSON.parse(storage.files.get(path.join(TICKETS, `${ID}.json`)) ?? '') as Ticket;
    expect(stored.requirements).toHaveLength(3);
    expect(stored.acceptanceCriteria?.map((c) => c.id)).toEqual(['AC1', 'AC2', 'AC3']);
  });

  it('prints the stored ticket as JSON with --json', () => {
    const { ctx, storage, out } = makeContext();
    storage.seed(path.join(INBOX, 'export.txt'), TEXT);
    expect(runCli(['ticket', 'add', 'export.txt', '--json'], ctx)).toBe(0);
    const ticket = JSON.parse(out.join('')) as Ticket;
    expect(ticket.id).toBe(ID);
    expect(ticket.description).toBe(TEXT);
  });

  it('stores tickets in FACTORY_TICKETS_DIR when configured', () => {
    const { ctx, storage } = makeContext({ FACTORY_TICKETS_DIR: INBOX });
    storage.seed(path.join(INBOX, 'export.txt'), TEXT);
    expect(runCli(['ticket', 'add', 'export.txt'], ctx)).toBe(0);
    expect(storage.files.has(path.join(INBOX, `${ID}.json`))).toBe(true);
  });

  it('exits 1 for a missing file', () => {
    const { ctx, err } = makeContext();
    expect(runCli(['ticket', 'add', 'nope.txt'], ctx)).toBe(1);
    expect(err.join('')).toContain('Ticket file not found: nope.txt');
  });

  it('exits 1 for an empty file', () => {
    const { ctx, storage, err } = makeContext();
    storage.seed(path.join(INBOX, 'empty.txt'), '  \n');
    expect(runCli(['ticket', 'add', 'empty.txt'], ctx)).toBe(1);
    expect(err.join('')).toMatch(/empty or contains only whitespace/);
  });

  it('rejects an oversized file without reading it', () => {
    const { ctx, storage, err } = makeContext();
    storage.seed(path.join(INBOX, 'big.txt'), 'x'.repeat(300_001));
    storage.failOn('readTextFile', new Error('should not be read'));
    expect(runCli(['ticket', 'add', 'big.txt'], ctx)).toBe(1);
    expect(err.join('')).toMatch(/too large/);
  });

  it('exits 1 with a clear message on a filesystem read error', () => {
    const { ctx, storage, err } = makeContext();
    storage.seed(path.join(INBOX, 'export.txt'), TEXT);
    storage.failOn('readTextFile', fsError('EACCES', 'EACCES: permission denied'));
    expect(runCli(['ticket', 'add', 'export.txt'], ctx)).toBe(1);
    expect(err.join('')).toContain('permission denied');
  });

  it('exits 1 when the ticket cannot be stored', () => {
    const { ctx, storage, err } = makeContext();
    storage.seed(path.join(INBOX, 'export.txt'), TEXT);
    storage.failOn('writeTextFileExclusive', fsError('ENOSPC'));
    expect(runCli(['ticket', 'add', 'export.txt'], ctx)).toBe(1);
    expect(err.join('')).toMatch(/could not be stored/);
  });

  it('exits 1 on invalid configuration', () => {
    const { ctx, err } = makeContext({ FACTORY_TICKETS_DIR: 'src/tickets' });
    expect(runCli(['ticket', 'list'], ctx)).toBe(1);
    expect(err.join('')).toContain('FACTORY_TICKETS_DIR');
  });
});

describe('factory ticket show / list', () => {
  function withSavedTicket() {
    const c = makeContext();
    c.storage.seed(path.join(INBOX, 'export.txt'), TEXT);
    runCli(['ticket', 'add', 'export.txt'], c.ctx);
    c.out.length = 0;
    return c;
  }

  it('shows a stored ticket', () => {
    const { ctx, out } = withSavedTicket();
    expect(runCli(['ticket', 'show', ID], ctx)).toBe(0);
    expect(out.join('\n')).toContain('R1 (line 3): Export filtered rows');
  });

  it('shows a stored ticket as JSON', () => {
    const { ctx, out } = withSavedTicket();
    expect(runCli(['ticket', 'show', ID, '--json'], ctx)).toBe(0);
    expect((JSON.parse(out.join('')) as Ticket).id).toBe(ID);
  });

  it('exits 1 for an unknown ticket ID', () => {
    const { ctx, err } = makeContext();
    expect(runCli(['ticket', 'show', 'T-20261205-000000000000'], ctx)).toBe(1);
    expect(err.join('')).toContain('was not found');
  });

  it('exits 1 for a malformed ticket ID', () => {
    const { ctx, err } = makeContext();
    expect(runCli(['ticket', 'show', '../secret'], ctx)).toBe(1);
    expect(err.join('')).toContain('not a valid ticket ID');
  });

  it('lists stored tickets', () => {
    const { ctx, out } = withSavedTicket();
    expect(runCli(['ticket', 'list'], ctx)).toBe(0);
    expect(out.join('\n')).toBe(`${ID}  [new]  Add CSV export`);
  });

  it('says so when there are no tickets', () => {
    const { ctx, out } = makeContext();
    expect(runCli(['ticket', 'list'], ctx)).toBe(0);
    expect(out.join('')).toBe('No tickets.');
  });

  it('warns about skipped files on stderr but still succeeds', () => {
    const { ctx, storage, err } = withSavedTicket();
    storage.seed(path.join(TICKETS, 'T-20261205-00000000dead.json'), 'garbage');
    expect(runCli(['ticket', 'list'], ctx)).toBe(0);
    expect(err.join('')).toContain('Skipped T-20261205-00000000dead.json');
  });

  it('lists as JSON', () => {
    const { ctx, out } = withSavedTicket();
    expect(runCli(['ticket', 'list', '--json'], ctx)).toBe(0);
    const listed = JSON.parse(out.join('')) as { tickets: Ticket[]; skipped: unknown[] };
    expect(listed.tickets.map((t) => t.id)).toEqual([ID]);
  });
});

describe('factory ticket usage errors', () => {
  it.each([
    [['ticket']],
    [['ticket', 'delete', 'x']],
    [['ticket', 'add']],
    [['ticket', 'add', 'a.txt', 'b.txt']],
    [['ticket', 'show']],
    [['ticket', 'list', 'extra']],
    [['ticket', 'list', '--verbose']],
  ])('exits 2 for %j', (argv) => {
    const { ctx, err } = makeContext();
    expect(runCli(argv, ctx)).toBe(2);
    expect(err.join('')).toContain('factory ticket');
  });
});
