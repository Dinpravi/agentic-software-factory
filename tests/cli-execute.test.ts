import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ProcessOutcome, ProcessRunRequest } from '../src/adapters/process.js';
import { EXECUTE_EXIT_CODES } from '../src/cli/execute-commands.js';
import { runCli, type CliContext } from '../src/cli/run.js';
import type { ExecutionResult, ExecutionReport } from '../src/types/index.js';
import { FACTORY_ROOT, WORKSPACE } from './support/execution.js';
import { MemoryFileStorage, fixedClock, fsError, sequenceRandom } from './support/fakes.js';
import { makeDraft, vagueTicketFields } from './support/planner.js';
import { FakeProcessRunner, VERSION_OK, claudeResult, exited } from './support/process.js';
import { makeTicket } from './support/tickets.js';
import { factoryTree, noValidationDeps, type MemoryTree } from './support/workspace.js';

const TICKETS = path.join(FACTORY_ROOT, 'tickets');
const RUNS = path.join(FACTORY_ROOT, 'runs');
const SECRET = 'sk-ant-api03-CLIEXECSECRET0987654321';
const EXEC_ID = 'E-20261205-0a0b0c0d0e0f';

type Respond = (req: ProcessRunRequest, tree: MemoryTree) => ProcessOutcome;

/** A report matching the rule-based plan for `makeTicket()`, filled in per step. */
function reportFor(req: ProcessRunRequest, overrides: Partial<ExecutionReport> = {}): ExecutionReport {
  const schema = JSON.parse(req.args[req.args.indexOf('--json-schema') + 1] ?? '{}') as {
    properties: { steps: { items: { properties: { stepId: { enum: string[] } } } } };
  };
  return {
    status: 'completed',
    summary: 'Implemented the plan.',
    steps: schema.properties.steps.items.properties.stepId.enum.map((stepId) => ({ stepId, status: 'completed' as const, notes: '' })),
    filesChanged: [{ path: 'export.ts', change: 'created' }],
    blockers: [],
    ...overrides,
  };
}

/** Simulates Claude Code writing a file in its working directory, then reporting. */
const implementing: Respond = (req, tree) => {
  tree.write(path.join(req.cwd ?? '/', 'export.ts'), 'export {};');
  return exited(claudeResult(reportFor(req)));
};

function makeContext(options: { respond?: Respond; ticket?: ReturnType<typeof makeTicket>; env?: Record<string, string>; tree?: MemoryTree; signal?: AbortSignal } = {}) {
  const tree = options.tree ?? factoryTree(FACTORY_ROOT);
  const storage = new MemoryFileStorage([TICKETS, RUNS]);
  const ticket = options.ticket ?? makeTicket();
  storage.seed(path.join(TICKETS, `${ticket.id}.json`), JSON.stringify(ticket));
  const respond = options.respond ?? implementing;
  const runner = new FakeProcessRunner((req, i) => (i === 0 || req.args[0] === '--version' ? VERSION_OK : respond(req, tree)));
  const out: string[] = [];
  const err: string[] = [];
  const ctx: CliContext = {
    rootDir: FACTORY_ROOT,
    cwd: FACTORY_ROOT,
    env: { HOME: '/virtual/home', ANTHROPIC_API_KEY: SECRET, ...options.env },
    deps: { fs: { isDirectory: () => true, isWritable: () => true }, runtime: { nodeVersion: '24.0.0' } },
    tickets: { storage, clock: fixedClock(), random: sequenceRandom() },
    planning: { storage, clock: fixedClock('2026-12-05T10:00:00.000Z'), processRunner: runner, claudeWorkDir: '/virtual/tmp' },
    execution: { inspector: tree.inspector(), fs: tree.fileSystem(), random: sequenceRandom([0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f]) },
    validation: noValidationDeps(tree),
    ...(options.signal ? { signal: options.signal } : {}),
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
  };
  return { ctx, ticket, storage, tree, runner, out, err };
}

function savedResult(storage: MemoryFileStorage): ExecutionResult | undefined {
  const raw = storage.files.get(path.join(RUNS, `${EXEC_ID}.json`));
  return raw === undefined ? undefined : (JSON.parse(raw) as ExecutionResult);
}

describe('factory execute: success', () => {
  it('plans, executes in the workspace, saves and prints the result (exit 0)', async () => {
    const { ctx, ticket, storage, tree, runner, out, err } = makeContext();
    const code = await runCli(['execute', ticket.id, '--provider', 'claude'], ctx);
    expect(code).toBe(0);
    expect(tree.has(path.join(WORKSPACE, 'export.ts'))).toBe(true);
    const exec = runner.calls.find((c) => c.args[0] === '-p');
    expect(exec?.cwd).toBe(WORKSPACE);
    expect(out.join('\n')).toMatch(new RegExp(`Execution ${EXEC_ID} for ${ticket.id}  \\[completed\\]`));
    expect(out.join('\n')).toContain('export.ts');
    expect(out.join('\n')).toContain('Independent validation: not performed');
    expect(err.join('\n')).toContain(`Saved ${path.join(RUNS, `${EXEC_ID}.json`)}`);
    expect(savedResult(storage)).toMatchObject({ executionId: EXEC_ID, ticketId: ticket.id, status: 'completed', provider: 'claude-code', planGeneratedBy: 'rule-based' });
  });

  it('prints JSON with --json', async () => {
    const { ctx, ticket, out } = makeContext();
    const code = await runCli(['execute', ticket.id, '--provider=claude', '--json'], ctx);
    expect(code).toBe(0);
    expect(JSON.parse(out.join('\n'))).toMatchObject({ status: 'completed', files: { created: ['export.ts'] } });
  });

  it('plans with Claude when --planner claude is given (planner runs outside the workspace)', async () => {
    const { ctx, ticket, runner } = makeContext({
      respond: (req, tree) => {
        if (req.args.includes('--tools') && req.args[req.args.indexOf('--tools') + 1] === '') return exited(claudeResult(makeDraft()));
        return implementing(req, tree);
      },
    });
    const code = await runCli(['execute', ticket.id, '--provider', 'claude', '--planner', 'claude'], ctx);
    expect(code).toBe(0);
    const [planning, execution] = runner.calls.filter((c) => c.args[0] === '-p');
    expect(planning?.cwd).toBe('/virtual/tmp');
    expect(execution?.cwd).toBe(WORKSPACE);
  });

  it('never leaks the API key from the environment', async () => {
    const { ctx, ticket, out, err, storage } = makeContext({ respond: () => exited('', { exitCode: 1, stderr: `boom ${SECRET}` }), env: { FACTORY_LOG_LEVEL: 'debug' } });
    await runCli(['execute', ticket.id, '--provider', 'claude'], ctx);
    expect([...out, ...err, ...storage.files.values()].join('\n')).not.toContain(SECRET);
  });
});

describe('factory execute: exit codes', () => {
  it('maps every status to a distinct exit code', () => {
    expect(EXECUTE_EXIT_CODES).toEqual({ completed: 0, failed: 1, needs_clarification: 3, blocked: 4, partially_completed: 5, cancelled: 130 });
  });

  it('refuses a plan that needs clarification (exit 3) without running Claude', async () => {
    const { ctx, ticket, runner, err, storage } = makeContext({ ticket: makeTicket(vagueTicketFields()) });
    const code = await runCli(['execute', ticket.id, '--provider', 'claude'], ctx);
    expect(code).toBe(3);
    expect(runner.calls).toHaveLength(0);
    expect(err.join('\n')).toMatch(/needs clarification, so it will not be executed/);
    expect(savedResult(storage)?.status).toBe('needs_clarification');
  });

  it('exits 4 when the workspace is unsafe', async () => {
    const tree = factoryTree(FACTORY_ROOT).write(path.join(WORKSPACE, '.env'), 'TOKEN=x');
    const { ctx, ticket, runner, out } = makeContext({ tree });
    expect(await runCli(['execute', ticket.id, '--provider', 'claude'], ctx)).toBe(4);
    expect(runner.calls).toHaveLength(0);
    expect(out.join('\n')).toMatch(/workspace_unsafe/);
  });

  it('exits 4 when Claude reports it is blocked', async () => {
    const { ctx, ticket } = makeContext({
      respond: (req) => exited(claudeResult(reportFor(req, { status: 'blocked', steps: [], filesChanged: [], blockers: ['Needs a shell to install a package.'] }))),
    });
    expect(await runCli(['execute', ticket.id, '--provider', 'claude'], ctx)).toBe(4);
  });

  it('exits 5 when only part of the plan was done', async () => {
    const { ctx, ticket } = makeContext({
      respond: (req, tree) => {
        tree.write(path.join(req.cwd ?? '/', 'export.ts'), 'x');
        const full = reportFor(req);
        return exited(claudeResult({ ...full, status: 'partially_completed', steps: full.steps.slice(0, 1) }));
      },
    });
    expect(await runCli(['execute', ticket.id, '--provider', 'claude'], ctx)).toBe(5);
  });

  it('exits 1 when Claude exits 0 but changed nothing', async () => {
    const { ctx, ticket, out } = makeContext({ respond: (req) => exited(claudeResult(reportFor(req))) });
    expect(await runCli(['execute', ticket.id, '--provider', 'claude'], ctx)).toBe(1);
    expect(out.join('\n')).toMatch(/\[failed\]/);
  });

  it.each([
    ['a missing executable', (): ProcessOutcome => ({ kind: 'not_found', message: 'spawn claude ENOENT' }), /unavailable/],
    ['a timeout', (): ProcessOutcome => ({ kind: 'timeout', stdout: '', stderr: '', durationMs: 1 }), /FACTORY_CLAUDE_EXECUTION_TIMEOUT_MS/],
    ['malformed output', (): ProcessOutcome => exited('nope'), /invalid_output/],
  ])('exits 1 on %s', async (_label, outcome, pattern) => {
    const { ctx, ticket, out } = makeContext({ respond: () => outcome() });
    expect(await runCli(['execute', ticket.id, '--provider', 'claude'], ctx)).toBe(1);
    expect(out.join('\n')).toMatch(pattern);
  });

  it('exits 130 when cancelled during execution', async () => {
    const controller = new AbortController();
    const { ctx, ticket } = makeContext({
      signal: controller.signal,
      respond: () => {
        controller.abort();
        return { kind: 'aborted', stdout: '', stderr: '', durationMs: 1 };
      },
    });
    expect(await runCli(['execute', ticket.id, '--provider', 'claude'], ctx)).toBe(130);
  });

  it('exits 130 when cancelled before anything ran', async () => {
    const controller = new AbortController();
    controller.abort();
    const { ctx, ticket, runner } = makeContext({ signal: controller.signal });
    expect(await runCli(['execute', ticket.id, '--provider', 'claude'], ctx)).toBe(130);
    expect(runner.calls).toHaveLength(0);
  });
});

describe('factory execute: usage and configuration', () => {
  it.each([
    [['execute'], /Expected exactly one ticket ID/],
    [['execute', 'T-1', 'T-2', '--provider', 'claude'], /Expected exactly one ticket ID/],
    [['execute', 'T-20261205-a1b2c3d4e5f6'], /--provider claude/],
    [['execute', 'T-20261205-a1b2c3d4e5f6', '--provider', 'rule-based'], /Unknown execution provider/],
    [['execute', 'T-20261205-a1b2c3d4e5f6', '--provider'], /needs a value/],
    [['execute', 'T-20261205-a1b2c3d4e5f6', '--provider', 'claude', '--planner', 'gpt'], /Unknown planner/],
    [['execute', 'T-20261205-a1b2c3d4e5f6', '--provider', 'claude', '--yolo'], /Unknown option: --yolo/],
  ])('exits 2 for %j', async (argv, pattern) => {
    const { ctx, runner, err } = makeContext();
    expect(await runCli(argv, ctx)).toBe(2);
    expect(err.join('\n')).toMatch(pattern);
    expect(runner.calls).toHaveLength(0);
  });

  it('exits 1 for an unknown ticket', async () => {
    const { ctx, err } = makeContext();
    expect(await runCli(['execute', 'T-20261205-ffffffffffff', '--provider', 'claude'], ctx)).toBe(1);
    expect(err.join('\n')).toMatch(/T-20261205-ffffffffffff/);
  });

  it('exits 1 for invalid execution configuration, listing each issue once', async () => {
    const { ctx, ticket, err } = makeContext({ env: { FACTORY_CLAUDE_EXECUTION_TIMEOUT_MS: 'never', FACTORY_CLAUDE_MODEL: 'bad model!' } });
    expect(await runCli(['execute', ticket.id, '--provider', 'claude'], ctx)).toBe(1);
    const text = err.join('\n');
    expect(text).toContain('FACTORY_CLAUDE_EXECUTION_TIMEOUT_MS');
    expect(text.match(/FACTORY_CLAUDE_MODEL/g)).toHaveLength(1);
  });

  it('refuses a workspace configured inside the factory source', async () => {
    const { ctx, ticket, runner } = makeContext({ env: { FACTORY_WORKSPACE_DIR: path.join(FACTORY_ROOT, 'src') } });
    expect(await runCli(['execute', ticket.id, '--provider', 'claude'], ctx)).toBe(1);
    expect(runner.calls).toHaveLength(0);
  });

  it('still prints the result when it cannot be saved', async () => {
    const { ctx, ticket, storage, out, err } = makeContext();
    storage.failOn('writeTextFileExclusive', fsError('EACCES'));
    expect(await runCli(['execute', ticket.id, '--provider', 'claude'], ctx)).toBe(0);
    expect(err.join('\n')).toMatch(/Could not save the execution result .*\(EACCES\)/);
    expect(out.join('\n')).toMatch(/\[completed\]/);
  });

  it('is listed in the help text', async () => {
    const { ctx, out } = makeContext();
    expect(await runCli(['help'], ctx)).toBe(0);
    expect(out.join('\n')).toContain('execute <ticket-id> --provider claude');
  });
});
