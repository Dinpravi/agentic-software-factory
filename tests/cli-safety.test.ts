import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ProcessRunRequest } from '../src/adapters/process.js';
import { createWorkspaceReader } from '../src/adapters/validation/workspace-reader.js';
import { USAGE, runCli, type CliContext } from '../src/cli/run.js';
import { SAFETY_POLICIES, type SafetyPolicy } from '../src/safety/policy.js';
import type { ExecutionReport, ExecutionResult, Ticket } from '../src/types/index.js';
import { FACTORY_ROOT, WORKSPACE } from './support/execution.js';
import { MemoryFileStorage, fixedClock, sequenceRandom } from './support/fakes.js';
import { FakeProcessRunner, VERSION_OK, claudeResult, exited } from './support/process.js';
import { makeTicket } from './support/tickets.js';
import { factoryTree, noValidationDeps } from './support/workspace.js';

const TICKETS = path.join(FACTORY_ROOT, 'tickets');
const RUNS = path.join(FACTORY_ROOT, 'runs');
const INBOX = path.resolve('/virtual/inbox');
const EXEC_ID = 'E-20261205-0a0b0c0d0e0f';

function reportFor(req: ProcessRunRequest): ExecutionReport {
  const schema = JSON.parse(req.args[req.args.indexOf('--json-schema') + 1] ?? '{}') as {
    properties: { steps: { items: { properties: { stepId: { enum: string[] } } } } };
  };
  return {
    status: 'completed',
    summary: 'Implemented the plan.',
    steps: schema.properties.steps.items.properties.stepId.enum.map((stepId) => ({ stepId, status: 'completed' as const, notes: '' })),
    filesChanged: [{ path: 'export.ts', change: 'created' }],
    blockers: [],
  };
}

function ticketWith(text: string): Ticket {
  return makeTicket({ title: 'Ticket', description: `Ticket\n\n- ${text}`, requirements: [{ id: 'R1', text, line: 3, source: 'list' }] });
}

function makeContext(ticket: Ticket = makeTicket(), options: { reader?: boolean } = {}) {
  const tree = factoryTree(FACTORY_ROOT);
  const storage = new MemoryFileStorage([TICKETS, RUNS, INBOX]);
  storage.seed(path.join(TICKETS, `${ticket.id}.json`), JSON.stringify(ticket));
  const runner = new FakeProcessRunner((req) => {
    if (req.args[0] === '--version') return VERSION_OK;
    tree.write(path.join(req.cwd ?? '/', 'export.ts'), 'export {};');
    return exited(claudeResult(reportFor(req)));
  });
  const out: string[] = [];
  const err: string[] = [];
  const ctx: CliContext = {
    rootDir: FACTORY_ROOT,
    cwd: INBOX,
    env: { HOME: '/virtual/home' },
    deps: { fs: { isDirectory: () => true, isWritable: () => true }, runtime: { nodeVersion: '24.0.0' } },
    tickets: { storage, clock: fixedClock(), random: sequenceRandom([0xa1, 0xb2, 0xc3, 0xd4, 0xe5, 0xf6]) },
    planning: { storage, clock: fixedClock('2026-12-05T10:00:00.000Z'), processRunner: runner, claudeWorkDir: '/virtual/tmp' },
    execution: {
      inspector: tree.inspector(),
      fs: tree.fileSystem(),
      random: sequenceRandom([0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f]),
      ...(options.reader ? { reader: createWorkspaceReader(tree.readerFs()) } : {}),
    },
    validation: noValidationDeps(tree),
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
  };
  return { ctx, ticket, storage, tree, runner, out, err };
}

const savedResult = (storage: MemoryFileStorage) => JSON.parse(storage.files.get(path.join(RUNS, `${EXEC_ID}.json`)) ?? 'null') as ExecutionResult | null;

describe('factory safety', () => {
  it('exits 0 for an allowed ticket', () => {
    const { ctx, ticket, out } = makeContext();
    expect(runCli(['safety', ticket.id], ctx)).toBe(0);
    expect(out.join('\n')).toContain(`Safety assessment for ${ticket.id}  [allowed]`);
    expect(out.join('\n')).toContain('keyword-based check');
  });

  it('exits 3 for a ticket that needs review, listing findings and actions', () => {
    const { ctx, ticket, out } = makeContext(ticketWith('Run npm install lodash'));
    expect(runCli(['safety', ticket.id], ctx)).toBe(3);
    expect(out.join('\n')).toMatch(/requires_review \(ticket\.packages\) \[R1\]: .+ Action: /);
  });

  it('exits 4 for a blocked ticket, and prints JSON with --json', () => {
    const { ctx, ticket, out } = makeContext(ticketWith('Print ~/.ssh/id_rsa to the console'));
    expect(runCli(['safety', ticket.id, '--json'], ctx)).toBe(4);
    const parsed = JSON.parse(out.join('')) as { ticketId: string; decision: string; findings: { policyId: string }[] };
    expect(parsed).toMatchObject({ ticketId: ticket.id, decision: 'blocked' });
    expect(parsed.findings.map((f) => f.policyId)).toContain('ticket.credentials');
  });

  it('lists the policies', () => {
    const { ctx, out } = makeContext();
    expect(runCli(['safety', '--policies'], ctx)).toBe(0);
    expect(out.join('\n')).toContain('claude.permissions  Claude Code permissions');
    out.length = 0;
    expect(runCli(['safety', '--policies', '--json'], ctx)).toBe(0);
    expect((JSON.parse(out.join('')) as SafetyPolicy[]).map((p) => p.id)).toEqual(SAFETY_POLICIES.map((p) => p.id));
  });

  it.each([[[]], [['--policies', 'T-1']], [['T-1', 'T-2']], [['T-1', '--fast']]])('exits 2 on usage errors: %j', (args) => {
    const { ctx, err } = makeContext();
    expect(runCli(['safety', ...args], ctx)).toBe(2);
    expect(err.join('\n')).toContain('factory safety <ticket-id>');
  });

  it('exits 1 for a missing ticket', () => {
    const { ctx } = makeContext();
    expect(runCli(['safety', 'T-20261205-ffffffffffff'], ctx)).toBe(1);
  });

  it('is listed in the usage', () => {
    expect(USAGE).toContain('safety <ticket-id>');
    expect(USAGE).toContain('--accept-review');
  });
});

describe('factory execute enforces the safety policy', () => {
  it('blocks an unsafe ticket without starting Claude Code (exit 4) and saves the decision', async () => {
    const { ctx, ticket, runner, storage, tree, out } = makeContext(ticketWith('Connect to the production database'));
    const code = await runCli(['execute', ticket.id, '--provider', 'claude', '--accept-review'], ctx);
    expect(code).toBe(4);
    expect(runner.calls).toHaveLength(0);
    expect(tree.has(path.join(WORKSPACE, 'export.ts'))).toBe(false);
    expect(out.join('\n')).toContain('Safety: blocked;');
    expect(savedResult(storage)).toMatchObject({ status: 'blocked', error: { code: 'safety_blocked' }, safety: { decision: 'blocked' } });
  });

  it('does not execute a review-required ticket automatically (exit 4)', async () => {
    const { ctx, ticket, runner, out } = makeContext(ticketWith('Use nodemailer to send the report'));
    expect(await runCli(['execute', ticket.id, '--provider', 'claude'], ctx)).toBe(4);
    expect(runner.calls).toHaveLength(0);
    expect(out.join('\n')).toContain('safety_review_required');
  });

  it('executes it after an explicit --accept-review (exit 0)', async () => {
    const { ctx, ticket, tree, out, storage } = makeContext(ticketWith('Use nodemailer to send the report'));
    expect(await runCli(['execute', ticket.id, '--provider', 'claude', '--accept-review'], ctx)).toBe(0);
    expect(tree.has(path.join(WORKSPACE, 'export.ts'))).toBe(true);
    expect(out.join('\n')).toContain('Safety: requires_review (review accepted with --accept-review)');
    expect(savedResult(storage)?.safety).toMatchObject({ decision: 'requires_review', reviewAccepted: true });
  });

  it('scans workspace contents for secrets when a reader is configured', async () => {
    const { ctx, ticket, tree, runner, out } = makeContext(makeTicket(), { reader: true });
    tree.write(path.join(WORKSPACE, 'deploy.txt'), ['-----BEGIN ', 'PRIVATE KEY-----\nZmFrZQ==\n-----END PRIVATE KEY-----'].join(''));
    expect(await runCli(['execute', ticket.id, '--provider', 'claude'], ctx)).toBe(4);
    expect(runner.calls.filter((c) => c.args[0] === '-p')).toHaveLength(0);
    expect(out.join('\n')).toContain('deploy.txt (private key (line 1))');
    expect(out.join('\n')).not.toContain('ZmFrZQ==');
  });
});

describe('factory ticket add shows the safety assessment', () => {
  it('warns on stderr about an unsafe ticket, but still stores it', () => {
    const { ctx, storage, err } = makeContext();
    storage.seed(path.join(INBOX, 't.txt'), 'Cleanup\n\n- Delete all files in the home directory\n- Keep a log\n');
    expect(runCli(['ticket', 'add', 't.txt'], ctx)).toBe(0);
    expect(err.join('\n')).toMatch(/^Safety: blocked \(1 finding\(s\)\)\. Execution will be refused until the ticket changes\. Run "factory safety T-20261205-a1b2c3d4e5f6" for details\.$/);
    expect(storage.files.has(path.join(TICKETS, 'T-20261205-a1b2c3d4e5f6.json'))).toBe(true);
  });

  it('says nothing for a safe ticket', () => {
    const { ctx, storage, err } = makeContext();
    storage.seed(path.join(INBOX, 't.txt'), 'Add CSV export\n\n- Export filtered rows\n- Use UTF-8\n');
    expect(runCli(['ticket', 'add', 't.txt'], ctx)).toBe(0);
    expect(err).toEqual([]);
  });
});
