import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ProcessOutcome, ProcessRunRequest } from '../src/adapters/process.js';
import { RunsRepository } from '../src/factory/runs/repository.js';
import { VALIDATE_EXIT_CODES } from '../src/cli/validate-commands.js';
import { runCli, type CliContext } from '../src/cli/run.js';
import type { ValidationResult } from '../src/types/index.js';
import { FACTORY_ROOT, WORKSPACE } from './support/execution.js';
import { MemoryFileStorage, fixedClock, fsError, sequenceRandom } from './support/fakes.js';
import { FakeProcessRunner, VERSION_OK, claudeResult, exited } from './support/process.js';
import { EXEC_ID, GOOD_FILES, ev, setupValidation, tap, type ValidationSetup } from './support/validation.js';
import { noValidationDeps } from './support/workspace.js';

const TICKETS = path.join(FACTORY_ROOT, 'tickets');
const RUNS = path.join(FACTORY_ROOT, 'runs');
const NODE = '/virtual/bin/node';
const SECRET = 'sk-ant-api03-CLIVALIDATESECRET12345678';
const VALIDATION_ID = 'V-20261205-0a0b0c0d0e0f';

type Respond = (req: ProcessRunRequest) => ProcessOutcome;

/** node --check passes; node test files pass both criteria. */
const nodeOk: Respond = (req) =>
  req.args.includes('--check') ? exited('') : exited(tap([[ev('AC1', 'exports filtered rows'), true], [ev('AC2', 'uses UTF-8'), true]]));

async function makeContext(options: { setup?: ValidationSetup; respond?: Respond; save?: boolean; env?: Record<string, string>; signal?: AbortSignal } = {}) {
  const setup = options.setup ?? (await setupValidation());
  const storage = new MemoryFileStorage([TICKETS, RUNS]);
  storage.seed(path.join(TICKETS, `${setup.ticket.id}.json`), JSON.stringify(setup.ticket));
  if (options.save !== false) {
    const runs = new RunsRepository(storage, RUNS);
    runs.saveExecutionResult(setup.execution);
    runs.saveExecutionRecord(setup.record);
  }
  const runner = new FakeProcessRunner((req) => (options.respond ?? nodeOk)(req));
  const out: string[] = [];
  const err: string[] = [];
  const ctx: CliContext = {
    rootDir: FACTORY_ROOT,
    cwd: FACTORY_ROOT,
    env: { HOME: '/virtual/home', ANTHROPIC_API_KEY: SECRET, ...options.env },
    deps: { fs: { isDirectory: () => true, isWritable: () => true }, runtime: { nodeVersion: '24.0.0' } },
    tickets: { storage, clock: fixedClock(), random: sequenceRandom() },
    planning: { storage, clock: fixedClock('2026-12-05T12:00:00.000Z'), processRunner: runner, claudeWorkDir: '/virtual/tmp' },
    execution: { inspector: setup.tree.inspector(), fs: setup.tree.fileSystem(), random: sequenceRandom([0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f]) },
    validation: { ...noValidationDeps(setup.tree), random: sequenceRandom([0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f]) },
    ...(options.signal ? { signal: options.signal } : {}),
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
  };
  return { ctx, setup, storage, runner, out, err };
}

function saved(storage: MemoryFileStorage): ValidationResult | undefined {
  const raw = storage.files.get(path.join(RUNS, `${VALIDATION_ID}.json`));
  return raw === undefined ? undefined : (JSON.parse(raw) as ValidationResult);
}

describe('factory validate', () => {
  it('validates the latest execution, saves the report and exits 0 when everything passed', async () => {
    const { ctx, setup, storage, runner, out, err } = await makeContext();
    const code = await runCli(['validate', setup.ticket.id, '--run-tests'], ctx);
    expect(code).toBe(0);
    expect(saved(storage)).toMatchObject({ validationId: VALIDATION_ID, executionId: EXEC_ID, status: 'passed' });
    const text = out.join('\n');
    expect(text).toMatch(new RegExp(`Validation ${VALIDATION_ID} for ${setup.ticket.id} \\(execution ${EXEC_ID}\\)  \\[passed\\]`));
    expect(text).toContain('AC1 passed');
    expect(text).toContain("the execution provider's claims were not used");
    expect(err.join('\n')).toContain(`Saved ${path.join(RUNS, `${VALIDATION_ID}.json`)}`);
    // Every process is the factory's Node.js, with arguments only and an empty environment.
    expect(runner.calls.every((c) => c.command === NODE && c.cwd === WORKSPACE && c.env?.ANTHROPIC_API_KEY === undefined)).toBe(true);
    expect(runner.calls.map((c) => c.args.at(-1))).toEqual([
      path.join(WORKSPACE, 'src/csv.js'),
      path.join(WORKSPACE, 'tests/csv.test.js'),
      path.join(WORKSPACE, 'tests/csv.test.js'),
    ]);
  });

  it('does not run test code without --run-tests (exit 3, not verifiable)', async () => {
    const { ctx, setup, runner, out } = await makeContext();
    expect(await runCli(['validate', setup.ticket.id], ctx)).toBe(3);
    expect(runner.calls.some((c) => c.args.includes('--test-reporter=tap'))).toBe(false);
    expect(out.join('\n')).toMatch(/Test execution: disabled/);
  });

  it('exits 1 when a test fails', async () => {
    const { ctx, setup, out } = await makeContext({
      respond: (req) => (req.args.includes('--check') ? exited('') : exited(tap([[ev('AC1', 'exports filtered rows'), false]]), { exitCode: 1 })),
    });
    expect(await runCli(['validate', setup.ticket.id, '--run-tests'], ctx)).toBe(1);
    expect(out.join('\n')).toMatch(/Failed checks:/);
  });

  it('exits 5 when only some criteria are verified', async () => {
    const { ctx, setup } = await makeContext({ respond: (req) => (req.args.includes('--check') ? exited('') : exited(tap([[ev('AC1', 'only'), true]]))) });
    expect(await runCli(['validate', setup.ticket.id, '--run-tests'], ctx)).toBe(5);
  });

  it('exits 1 for malformed JavaScript', async () => {
    const setup = await setupValidation({ files: { ...GOOD_FILES, 'src/bad.js': 'const = ;\n' } });
    const { ctx } = await makeContext({
      setup,
      respond: (req) =>
        req.args.includes('--check') && String(req.args.at(-1)).endsWith('bad.js')
          ? exited('', { exitCode: 1, stderr: `${path.join(WORKSPACE, 'src/bad.js')}:1\nconst = ;\n\nSyntaxError: Unexpected token '='\n` })
          : nodeOk(req),
    });
    expect(await runCli(['validate', setup.ticket.id], ctx)).toBe(1);
  });

  it('exits 4 when the workspace is missing', async () => {
    const setup = await setupValidation();
    setup.tree.remove(WORKSPACE);
    const { ctx, out } = await makeContext({ setup });
    expect(await runCli(['validate', setup.ticket.id], ctx)).toBe(4);
    expect(out.join('\n')).toMatch(/workspace_unavailable/);
  });

  it('exits 130 when cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    const { ctx, setup, runner } = await makeContext({ signal: controller.signal });
    expect(await runCli(['validate', setup.ticket.id, '--run-tests'], ctx)).toBe(130);
    expect(runner.calls).toHaveLength(0);
  });

  it('reports that validation cannot proceed when the ticket was never executed (exit 4)', async () => {
    const { ctx, setup, err, storage } = await makeContext({ save: false });
    expect(await runCli(['validate', setup.ticket.id], ctx)).toBe(4);
    expect(err.join('\n')).toMatch(/has not been executed .* validation cannot proceed/);
    expect(saved(storage)).toBeUndefined();
  });

  it('exits 4 when the execution has no record', async () => {
    const setup = await setupValidation();
    const { ctx, storage, err } = await makeContext({ setup, save: false });
    new RunsRepository(storage, RUNS).saveExecutionResult(setup.execution);
    expect(await runCli(['validate', setup.ticket.id], ctx)).toBe(4);
    expect(err.join('\n')).toMatch(/execution record .* was not found/);
  });

  it('exits 1 for a malformed execution result named with --execution, and skips it otherwise', async () => {
    const { ctx, setup, storage, err } = await makeContext({ save: false });
    storage.seed(path.join(RUNS, `${EXEC_ID}.json`), '{ not json');
    expect(await runCli(['validate', setup.ticket.id, '--execution', EXEC_ID], ctx)).toBe(1);
    expect(err.join('\n')).toMatch(/is not valid JSON/);
    err.length = 0;
    expect(await runCli(['validate', setup.ticket.id], ctx)).toBe(4);
    expect(err.join('\n')).toMatch(/Skipped E-20261205-0a0b0c0d0e0f\.json/);
  });

  it('defaults to the latest execution that changed files', async () => {
    const { ctx, setup, storage, err } = await makeContext();
    const newer = { ...setup.execution, executionId: 'E-20261206-0a0b0c0d0e0f', completedAt: '2026-12-06T00:00:00.000Z', status: 'blocked', files: { created: [], modified: [], deleted: [] }, completedSteps: [], stepReports: [], unfinishedSteps: ['S1', 'S2'], error: { code: 'workspace_unsafe', message: 'x', retryable: false } };
    new RunsRepository(storage, RUNS).saveExecutionResult(newer as typeof setup.execution);
    expect(await runCli(['validate', setup.ticket.id, '--run-tests'], ctx)).toBe(0);
    expect(err.join('\n')).toContain(`Using execution ${EXEC_ID}, the latest that changed files`);
  });

  it('exits 1 for a tampered execution record', async () => {
    const { ctx, setup, storage } = await makeContext({ save: false });
    const runs = new RunsRepository(storage, RUNS);
    runs.saveExecutionResult(setup.execution);
    storage.seed(path.join(RUNS, `${EXEC_ID}.record.json`), JSON.stringify({ ...setup.record, ticketId: 'T-20261205-ffffffffffff' }));
    expect(await runCli(['validate', setup.ticket.id], ctx)).toBe(1);
  });

  it('refuses an execution of another ticket', async () => {
    const { ctx, setup, storage, err } = await makeContext({ save: false });
    new RunsRepository(storage, RUNS).saveExecutionResult({ ...setup.execution, ticketId: 'T-20261205-ffffffffffff' });
    expect(await runCli(['validate', setup.ticket.id, `--execution=${EXEC_ID}`], ctx)).toBe(1);
    expect(err.join('\n')).toMatch(/belongs to ticket T-20261205-ffffffffffff/);
  });

  it.each([
    [['validate'], /Expected exactly one ticket ID/],
    [['validate', 'T-1', '--yolo'], /Unknown option: --yolo/],
    [['validate', 'T-1', '--execution'], /needs a value/],
  ])('exits 2 for %j', async (argv, message) => {
    const { ctx, err } = await makeContext();
    expect(await runCli(argv, ctx)).toBe(2);
    expect(err.join('\n')).toMatch(message);
  });

  it('exits 1 for invalid configuration and unknown tickets', async () => {
    const a = await makeContext({ env: { FACTORY_VALIDATION_TEST_TIMEOUT_MS: 'never' } });
    expect(await runCli(['validate', a.setup.ticket.id], a.ctx)).toBe(1);
    expect(a.err.join('\n')).toContain('FACTORY_VALIDATION_TEST_TIMEOUT_MS');
    const b = await makeContext();
    expect(await runCli(['validate', 'T-20261205-ffffffffffff'], b.ctx)).toBe(1);
  });

  it('prints JSON with --json, still prints when the report cannot be saved, and leaks no secrets', async () => {
    const { ctx, setup, storage, out, err } = await makeContext({ respond: (req) => (req.args.includes('--check') ? exited('', { stderr: SECRET }) : exited(`${tap([[ev('AC1', 'a'), true], [ev('AC2', 'b'), true]])}\n${SECRET}`)) });
    storage.failOn('writeTextFileExclusive', fsError('EACCES'));
    expect(await runCli(['validate', setup.ticket.id, '--run-tests', '--json'], ctx)).toBe(0);
    expect(JSON.parse(out.join('\n'))).toMatchObject({ status: 'passed', evidence: { providerClaimsUsed: false } });
    expect(err.join('\n')).toMatch(/Could not save the validation report .*EACCES/);
    expect([...out, ...err].join('\n')).not.toContain(SECRET);
  });

  it('maps every status to an exit code', () => {
    expect(VALIDATE_EXIT_CODES).toEqual({ passed: 0, failed: 1, not_verifiable: 3, blocked: 4, partially_passed: 5, cancelled: 130 });
  });

  it('is listed in the help text', async () => {
    const { ctx, out } = await makeContext();
    await runCli(['help'], ctx);
    expect(out.join('\n')).toContain('validate <ticket-id> [--execution <id>] [--run-tests] [--json]');
  });
});

describe('factory execute then factory validate', () => {
  it('validates exactly what execute recorded', async () => {
    const setup = await setupValidation({ files: {} });
    const { ctx, storage, err } = await makeContext({
      setup,
      save: false,
      respond: (req) => {
        if (req.args[0] === '--version') return VERSION_OK;
        if (req.args[0] === '-p') {
          // Simulated Claude Code: writes the files and reports success.
          for (const [rel, content] of Object.entries(GOOD_FILES)) setup.tree.write(path.join(WORKSPACE, rel), content);
          const schema = JSON.parse(req.args[req.args.indexOf('--json-schema') + 1] ?? '{}') as { properties: { steps: { items: { properties: { stepId: { enum: string[] } } } } } };
          const steps = schema.properties.steps.items.properties.stepId.enum.map((stepId) => ({ stepId, status: 'completed', notes: '' }));
          return exited(claudeResult({ status: 'completed', summary: 'done', steps, filesChanged: Object.keys(GOOD_FILES).map((p) => ({ path: p, change: 'created' })), blockers: [] }));
        }
        return nodeOk(req);
      },
    });
    expect(await runCli(['execute', setup.ticket.id, '--provider', 'claude'], ctx)).toBe(0);
    expect(storage.files.has(path.join(RUNS, `${EXEC_ID}.json`))).toBe(true);
    expect(storage.files.has(path.join(RUNS, `${EXEC_ID}.record.json`))).toBe(true);
    err.length = 0;
    const code = await runCli(['validate', setup.ticket.id, '--run-tests'], ctx);
    expect(err.join('\n')).not.toMatch(/Skipped/);
    expect(code).toBe(0);
    expect(saved(storage)).toMatchObject({ executionId: EXEC_ID, status: 'passed' });
  });
});
