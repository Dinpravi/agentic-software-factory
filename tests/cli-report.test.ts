import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPORT_EXIT_CODES } from '../src/cli/report-commands.js';
import { runCli, type CliContext } from '../src/cli/run.js';
import type { TicketReport } from '../src/types/index.js';
import { FACTORY_ROOT } from './support/execution.js';
import { fixedClock, sequenceRandom } from './support/fakes.js';
import { FakeProcessRunner, exited } from './support/process.js';
import { REPORT_ID, RUNS, reportFixture, validateFixture, type ReportFixture } from './support/reporting.js';
import { EXEC_ID, ev, tap } from './support/validation.js';
import { noValidationDeps } from './support/workspace.js';

const SECRET = ['sk', 'ant', 'api03', 'CLIREPORTSECRET12345678'].join('-');

function context(fixture: ReportFixture, env: Record<string, string> = {}) {
  const runner = new FakeProcessRunner(() => exited(''));
  const out: string[] = [];
  const err: string[] = [];
  const { storage, setup } = fixture;
  const ctx: CliContext = {
    rootDir: FACTORY_ROOT,
    cwd: FACTORY_ROOT,
    env: { HOME: '/virtual/home', ANTHROPIC_API_KEY: SECRET, ...env },
    deps: { fs: { isDirectory: () => true, isWritable: () => true }, runtime: { nodeVersion: '24.0.0' } },
    tickets: { storage, clock: fixedClock('2026-12-05T13:00:00.000Z'), random: sequenceRandom([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff]) },
    planning: { storage, clock: fixedClock(), processRunner: runner, claudeWorkDir: '/virtual/tmp' },
    execution: { inspector: setup.tree.inspector(), fs: setup.tree.fileSystem(), random: sequenceRandom() },
    validation: { ...noValidationDeps(setup.tree), random: sequenceRandom() },
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
  };
  return { ctx, runner, out, err };
}

const savedReport = (fixture: ReportFixture) => fixture.storage.files.get(path.join(RUNS, `${REPORT_ID}.json`));
const savedMarkdown = (fixture: ReportFixture) => fixture.storage.files.get(path.join(RUNS, `${REPORT_ID}.md`));

describe('factory report', () => {
  it('prints Markdown, saves JSON and Markdown under runs/ and exits 0 for a completed ticket', async () => {
    const fixture = await reportFixture();
    await validateFixture(fixture);
    const { ctx, runner, out, err } = context(fixture);
    expect(await runCli(['report', fixture.setup.ticket.id], ctx)).toBe(0);
    expect(out.join('\n')).toContain('**Overall status: completed**');
    expect(err.join('\n')).toContain(`Saved ${path.join(RUNS, `${REPORT_ID}.json`)} and ${path.join(RUNS, `${REPORT_ID}.md`)}`);
    expect(JSON.parse(savedReport(fixture) ?? '')).toMatchObject({ reportId: REPORT_ID, overall: { status: 'completed' } });
    expect(savedMarkdown(fixture)).toBe(out.join('\n'));
    // No process was started: reports read records only.
    expect(runner.calls).toEqual([]);
  });

  it.each([['--format', 'json'], ['--format=json'], ['--json']])('prints the JSON report with %s', async (...flags) => {
    const fixture = await reportFixture();
    await validateFixture(fixture);
    const { ctx, out } = context(fixture);
    expect(await runCli(['report', fixture.setup.ticket.id, ...flags], ctx)).toBe(0);
    const printed = JSON.parse(out.join('\n')) as TicketReport;
    expect(printed).toEqual(JSON.parse(savedReport(fixture) ?? ''));
    expect(printed.execution.executionId).toBe(EXEC_ID);
  });

  it('accepts --execution <id> and --execution=<id>', async () => {
    const fixture = await reportFixture();
    const { ctx, out } = context(fixture);
    expect(await runCli(['report', fixture.setup.ticket.id, `--execution=${EXEC_ID}`, '--json'], ctx)).toBe(REPORT_EXIT_CODES.not_verifiable);
    expect((JSON.parse(out.join('\n')) as TicketReport).execution.executionId).toBe(EXEC_ID);
  });

  it.each([
    ['failed validation', 1, { respond: () => exited(tap([[ev('AC1', 'exports filtered rows'), false]]), { exitCode: 1 }) }],
    ['partial validation', 5, { respond: () => exited(tap([[ev('AC1', 'exports filtered rows'), true]])) }],
    ['no test execution', 6, { runTests: false }],
  ] as const)('exits by overall status: %s -> %i', async (_label, code, options) => {
    const fixture = await reportFixture();
    await validateFixture(fixture, options);
    const { ctx } = context(fixture);
    expect(await runCli(['report', fixture.setup.ticket.id], ctx)).toBe(code);
  });

  it('exits 4 for a blocked ticket and 6 when nothing was validated', async () => {
    const blocked = await reportFixture({
      executionOverrides: {
        status: 'blocked',
        completedSteps: [],
        files: { created: [], modified: [], deleted: [] },
        safety: { decision: 'blocked', summary: 'Blocked by policy.', findings: [], reviewAccepted: false },
      },
    });
    expect(await runCli(['report', blocked.setup.ticket.id], context(blocked).ctx)).toBe(4);
    const unvalidated = await reportFixture();
    expect(await runCli(['report', unvalidated.setup.ticket.id], context(unvalidated).ctx)).toBe(6);
  });

  it('prints warnings about corrupt records on stderr', async () => {
    const fixture = await reportFixture();
    fixture.storage.seed(path.join(RUNS, 'V-20261205-333333333333.json'), '{');
    const { ctx, err } = context(fixture);
    expect(await runCli(['report', fixture.setup.ticket.id], ctx)).toBe(6);
    expect(err.join('\n')).toContain('Warning: Validation report V-20261205-333333333333.json was skipped');
  });

  it.each([
    [[]],
    [['T-20261205-000000000001', 'T-20261205-000000000002']],
    [['T-20261205-000000000001', '--format', 'html']],
    [['T-20261205-000000000001', '--execution']],
    [['T-20261205-000000000001', '--force']],
  ])('usage error for %j exits 2 and writes nothing', async (args) => {
    const fixture = await reportFixture();
    const before = new Map(fixture.storage.files);
    const { ctx, err } = context(fixture);
    expect(await runCli(['report', ...args], ctx)).toBe(2);
    expect(err.join('\n')).toContain('factory report <ticket-id>');
    expect(fixture.storage.files).toEqual(before);
  });

  it.each(['../T-20261205-000000000001', 'T-20261205-zzz', '/etc/passwd'])('rejects the invalid ticket ID %j with exit 1 and writes nothing', async (id) => {
    const fixture = await reportFixture();
    const before = new Map(fixture.storage.files);
    const { ctx, err } = context(fixture);
    expect(await runCli(['report', id], ctx)).toBe(1);
    expect(err.join('\n')).toMatch(/not a valid ticket ID|ticket ID/i);
    expect(fixture.storage.files).toEqual(before);
  });

  it('rejects path traversal in --execution', async () => {
    const fixture = await reportFixture();
    const before = new Map(fixture.storage.files);
    const { ctx } = context(fixture);
    expect(await runCli(['report', fixture.setup.ticket.id, '--execution', '../../etc/passwd'], ctx)).toBe(1);
    expect(fixture.storage.files).toEqual(before);
  });

  it('never prints or saves secrets from the environment or records', async () => {
    const fixture = await reportFixture({ executionOverrides: { summary: `Key was ${SECRET}` } });
    const { ctx, out, err } = context(fixture);
    await runCli(['report', fixture.setup.ticket.id, '--json'], ctx);
    for (const text of [out.join('\n'), err.join('\n'), savedReport(fixture) ?? '', savedMarkdown(fixture) ?? '']) {
      expect(text).not.toContain(SECRET);
    }
    expect(out.join('\n')).toContain('[REDACTED]');
  });

  it('does not modify the workspace; it only adds the report files to runs/', async () => {
    const fixture = await reportFixture();
    await validateFixture(fixture);
    const tree = fixture.setup.tree.dump();
    const before = new Set(fixture.storage.files.keys());
    const { ctx } = context(fixture);
    await runCli(['report', fixture.setup.ticket.id], ctx);
    expect(fixture.setup.tree.dump()).toEqual(tree);
    const added = [...fixture.storage.files.keys()].filter((f) => !before.has(f));
    expect(added.sort()).toEqual([path.join(RUNS, `${REPORT_ID}.json`), path.join(RUNS, `${REPORT_ID}.md`)]);
  });

  it('still prints the report when it cannot be saved, and says so', async () => {
    const fixture = await reportFixture();
    fixture.storage.failOn('writeTextFileExclusive', Object.assign(new Error('EACCES'), { code: 'EACCES' }));
    const { ctx, out, err } = context(fixture);
    expect(await runCli(['report', fixture.setup.ticket.id], ctx)).toBe(6);
    expect(out.join('\n')).toContain('# Ticket report');
    expect(err.join('\n')).toMatch(/Could not save the report/);
  });

  it('is listed in the main usage', async () => {
    const fixture = await reportFixture();
    const { ctx, out } = context(fixture);
    await runCli(['help'], ctx);
    expect(out.join('\n')).toContain('report <ticket-id> [--execution <id>] [--format markdown|json]');
  });
});
