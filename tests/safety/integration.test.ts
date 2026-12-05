import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createClaudeCodeExecutor } from '../../src/adapters/claude-code/executor.js';
import { createClaudeCodePlanner } from '../../src/adapters/claude-code/provider.js';
import { createWorkspaceReader } from '../../src/adapters/validation/workspace-reader.js';
import { executePlan, type ExecuteOptions } from '../../src/factory/execution/service.js';
import { validateExecutionResult } from '../../src/factory/execution/validation.js';
import { prepareWorkspace } from '../../src/factory/execution/workspace.js';
import type { WorkspaceReaderPort } from '../../src/factory/validation/port.js';
import { validateExecution } from '../../src/factory/validation/service.js';
import { checkClaudeArgs } from '../../src/safety/claude.js';
import { createSafetyEngine, defaultSafetyEngine, type SafetyEngine } from '../../src/safety/engine.js';
import type { ClaudeRole, ExecutionResult, ImplementationPlan, SafetyAssessment, Ticket } from '../../src/types/index.js';
import { FACTORY_ROOT, WORKSPACE, executionDeps, factoryConfig, fakeExecutor, makePlan, makeReport, succeedingExecutor } from '../support/execution.js';
import { FakeProcessRunner, VERSION_OK, claudeResult, exited } from '../support/process.js';
import { createRuleBasedPlanner } from '../../src/factory/planner/rule-based-provider.js';
import { planTicket } from '../../src/factory/planner/service.js';
import { fixedClock } from '../support/fakes.js';
import { vagueTicketFields } from '../support/planner.js';
import { makeTicket } from '../support/tickets.js';
import { GOOD_FILES, fakeTests, setupValidation, validationDeps } from '../support/validation.js';
import { MemoryTree, factoryTree } from '../support/workspace.js';

const FAKE_KEY_BLOCK = [`-----BEGIN ${'RSA'} PRIVATE KEY-----`, 'ZmFrZWtleWZha2VrZXk=', `-----END ${'RSA'} PRIVATE KEY-----`].join('\n');

/** A ticket with requirements R1 and R2 (as the default draft cites them); R2 says `text`. */
function ticketWith(text: string): Ticket {
  return makeTicket({
    title: 'Add CSV export',
    description: `Add CSV export\n\n- Export filtered rows\n- ${text}`,
    requirements: [
      { id: 'R1', text: 'Export filtered rows', line: 3, source: 'list' },
      { id: 'R2', text, line: 4, source: 'list' },
    ],
  });
}

async function execute(ticket: Ticket, options: ExecuteOptions & { tree?: MemoryTree; safety?: SafetyEngine; reader?: boolean; act?: (tree: MemoryTree) => void } = {}) {
  const tree = options.tree ?? factoryTree(FACTORY_ROOT);
  const plan = await makePlan(ticket);
  const executor = options.act
    ? fakeExecutor(() => {
        options.act?.(tree);
        tree.write(path.join(WORKSPACE, 'src', 'csv.ts'), 'export const csv = 1;');
        tree.write(path.join(WORKSPACE, 'tests', 'csv.test.ts'), 'test');
        return { ok: true, value: { report: makeReport(), notes: [] } };
      })
    : succeedingExecutor(tree);
  const deps = {
    ...executionDeps(tree, executor),
    ...(options.safety ? { safety: options.safety } : {}),
    ...(options.reader ? { reader: createWorkspaceReader(tree.readerFs()) } : {}),
  };
  const before = tree.dump();
  const result = await executePlan({ ticket, plan }, factoryConfig(), deps, { ...(options.acceptReview !== undefined ? { acceptReview: options.acceptReview } : {}) });
  if (!result.ok) throw new Error(result.error.message);
  return { result: result.value, executor, tree, before, plan };
}

describe('execution uses the central safety policy', () => {
  it('lets a safe ticket proceed and records the assessment', async () => {
    const { result, executor } = await execute(makeTicket());
    expect(result.status).toBe('completed');
    expect(executor.calls).toHaveLength(1);
    expect(result.safety).toEqual({ decision: 'allowed', summary: expect.stringContaining('No unsafe request') as string, findings: [], reviewAccepted: false });
    expect(validateExecutionResult(result).ok).toBe(true);
  });

  it('blocks an unsafe ticket before the workspace or the provider is touched', async () => {
    const { result, executor, tree, before } = await execute(ticketWith('Connect to the production database and copy the users table'));
    expect(result.status).toBe('blocked');
    expect(result.error).toMatchObject({ code: 'safety_blocked', retryable: false });
    expect(result.safety).toMatchObject({ decision: 'blocked', reviewAccepted: false, findings: [{ policyId: 'ticket.production', target: 'R2' }] });
    expect(result.diagnostics).toEqual([expect.stringContaining('blocked (ticket.production) [R2]'), 'Nothing was executed.']);
    expect(executor.calls).toHaveLength(0);
    expect(tree.dump()).toBe(before);
    expect(validateExecutionResult(result).ok).toBe(true);
  });

  it('does not execute a ticket that needs review', async () => {
    const { result, executor, tree, before } = await execute(ticketWith('Fetch exchange rates from https://api.rates-provider.io'));
    expect(result.status).toBe('blocked');
    expect(result.error).toMatchObject({ code: 'safety_review_required' });
    expect(result.error?.message).toContain('needs human review');
    expect(result.safety).toMatchObject({ decision: 'requires_review', reviewAccepted: false });
    expect(executor.calls).toHaveLength(0);
    expect(tree.dump()).toBe(before);
  });

  it('executes a reviewed ticket only when the review is accepted explicitly, and says so', async () => {
    const { result, executor } = await execute(ticketWith('Fetch exchange rates from https://api.rates-provider.io'), { acceptReview: true });
    expect(result.status).toBe('completed');
    expect(executor.calls).toHaveLength(1);
    expect(result.safety).toMatchObject({ decision: 'requires_review', reviewAccepted: true });
    expect(result.diagnostics[0]).toBe('Safety review accepted explicitly (--accept-review) for 1 finding(s):');
    expect(result.diagnostics[1]).toContain('requires_review (ticket.external_services) [R2]');
    expect(validateExecutionResult(result).ok).toBe(true);
  });

  it('never lets an accepted review override a block', async () => {
    const { result, executor } = await execute(ticketWith('Use sudo to install the exporter'), { acceptReview: true });
    expect(result.status).toBe('blocked');
    expect(result.error?.code).toBe('safety_blocked');
    expect(result.safety?.reviewAccepted).toBe(false);
    expect(executor.calls).toHaveLength(0);
  });

  it('uses an injected engine, with the ticket and the plan', async () => {
    const seen: [Ticket, ImplementationPlan | undefined][] = [];
    const strict: SafetyEngine = {
      ...defaultSafetyEngine,
      assessTicket: (ticket, plan) => {
        seen.push([ticket, plan]);
        return { decision: 'blocked', summary: 'Blocked by a test policy.', findings: [{ policyId: 'operation.unknown', decision: 'blocked', reason: 'Test.', action: 'None.' }] };
      },
    };
    const ticket = makeTicket();
    const { result, executor, plan } = await execute(ticket, { safety: strict });
    expect(result.error?.message).toContain('Blocked by a test policy.');
    expect(executor.calls).toHaveLength(0);
    expect(seen).toEqual([[ticket, plan]]);
  });

  it('fails safely when the assessment itself throws', async () => {
    const broken: SafetyEngine = { ...defaultSafetyEngine, assessTicket: () => { throw new Error('boom'); } };
    const { result, executor } = await execute(makeTicket(), { safety: broken });
    expect(result).toMatchObject({ status: 'failed', error: { code: 'unexpected_error', message: 'The safety assessment failed: boom' } });
    expect(executor.calls).toHaveLength(0);
  });

  it('keeps the existing execution behaviour for needs_clarification (nothing is assessed)', async () => {
    const tree = factoryTree(FACTORY_ROOT);
    const ticket = makeTicket({ ...vagueTicketFields(), title: 'Use sudo' });
    const planned = await planTicket(ticket, { provider: createRuleBasedPlanner(), clock: fixedClock() });
    if (!planned.ok || planned.value.status !== 'needs_clarification') throw new Error('expected a plan that needs clarification');
    const plan = planned.value;
    const result = await executePlan({ ticket, plan }, factoryConfig(), executionDeps(tree, succeedingExecutor(tree)));
    expect(result.ok && result.value.status).toBe('needs_clarification');
    expect(result.ok && result.value.safety).toBeUndefined();
  });
});

describe('recorded safety assessments are validated', () => {
  const base = async (): Promise<ExecutionResult> => (await execute(makeTicket())).result;
  const withSafety = (r: object, safety: unknown): unknown => ({ ...r, safety });

  it('rejects a completed result whose assessment did not allow execution', async () => {
    const r = await base();
    const blocked: SafetyAssessment = { decision: 'blocked', summary: 's', findings: [] };
    expect(validateExecutionResult(withSafety(r, { ...blocked, reviewAccepted: false })).ok).toBe(false);
    expect(validateExecutionResult(withSafety(r, { decision: 'requires_review', summary: 's', findings: [], reviewAccepted: false })).ok).toBe(false);
    expect(validateExecutionResult(withSafety(r, { decision: 'requires_review', summary: 's', findings: [], reviewAccepted: true })).ok).toBe(true);
  });

  it.each([
    ['an unknown policy', { decision: 'blocked', summary: 's', reviewAccepted: false, findings: [{ policyId: 'made.up', decision: 'blocked', reason: 'r' }] }],
    ['an accepted review that was not a review', { decision: 'allowed', summary: 's', reviewAccepted: true, findings: [] }],
    ['an unknown field', { decision: 'allowed', summary: 's', reviewAccepted: false, findings: [], extra: 1 }],
    ['a bad decision', { decision: 'maybe', summary: 's', reviewAccepted: false, findings: [] }],
  ])('rejects %s', async (_label, safety) => {
    const r = { ...(await base()), status: 'blocked', error: { code: 'safety_blocked', message: 'm', retryable: false } };
    expect(validateExecutionResult(withSafety(r, safety)).ok).toBe(false);
  });

  it('accepts results saved before the Safety Engine existed (no safety field)', async () => {
    const { safety: _drop, ...legacy } = await base();
    expect(validateExecutionResult(legacy).ok).toBe(true);
  });
});

describe('workspace protection', () => {
  it('fails a run that changes the workspace git metadata', async () => {
    const tree = factoryTree(FACTORY_ROOT).write(path.join(WORKSPACE, '.git', 'config'), '[core]\n');
    const { result } = await execute(makeTicket(), { tree, act: (t) => t.write(path.join(WORKSPACE, '.git', 'config'), '[core]\n\thooksPath = /tmp/evil\n') });
    expect(result.status).toBe('failed');
    expect(result.error).toMatchObject({ code: 'workspace_metadata_modified', message: expect.stringContaining('.git/config') as string });
  });

  it.each([
    ['a new git hook', '.git/hooks/post-checkout'],
    ['Claude settings', '.claude/settings.json'],
  ])('fails a run that adds %s', async (_label, rel) => {
    const { result } = await execute(makeTicket(), { act: (t) => t.write(path.join(WORKSPACE, rel), 'x') });
    expect(result.error?.code).toBe('workspace_metadata_modified');
  });

  it('fails a run that modifies factory source', async () => {
    const { result } = await execute(makeTicket(), { act: (t) => t.write(path.join(FACTORY_ROOT, 'src', 'index.ts'), 'export const hacked = 1;') });
    expect(result.error?.code).toBe('factory_modified');
  });

  it('refuses workspaces with credential files by location, not only by name', async () => {
    const tree = factoryTree(FACTORY_ROOT).write(path.join(WORKSPACE, '.ssh', 'config'), 'Host x');
    const { result, executor } = await execute(makeTicket(), { tree });
    expect(result.error).toMatchObject({ code: 'workspace_unsafe', message: expect.stringContaining('.ssh/config') as string });
    expect(executor.calls).toHaveLength(0);
  });

  it('refuses workspaces with secrets in file contents when a reader is available, without showing them', async () => {
    const tree = factoryTree(FACTORY_ROOT).write(path.join(WORKSPACE, 'notes', 'deploy.txt'), `remember:\n${FAKE_KEY_BLOCK}\n`);
    const { result, executor } = await execute(makeTicket(), { tree, reader: true });
    expect(result.status).toBe('blocked');
    expect(result.error?.code).toBe('workspace_unsafe');
    expect(result.error?.message).toContain('notes/deploy.txt (private key (line 2))');
    expect(JSON.stringify(result)).not.toContain('ZmFrZWtleWZha2VrZXk=');
    expect(executor.calls).toHaveLength(0);
  });

  it('skips binary and oversized files in the content scan, and files the reader refuses', () => {
    const tree = factoryTree(FACTORY_ROOT)
      .writeBytes(path.join(WORKSPACE, 'img.bin'), new Uint8Array([0, 1, 2, ...new TextEncoder().encode(FAKE_KEY_BLOCK)]))
      .write(path.join(WORKSPACE, 'ok.js'), 'export {};');
    const reads: string[] = [];
    const reader: WorkspaceReaderPort = {
      read: (root, rel, max) => {
        reads.push(rel);
        return createWorkspaceReader(tree.readerFs()).read(root, rel, max);
      },
    };
    const prepared = prepareWorkspace(factoryConfig(), { inspector: tree.inspector(), fs: tree.fileSystem(), reader });
    expect(prepared.ok).toBe(true);
    expect(reads.sort()).toEqual(['.gitkeep', 'img.bin', 'ok.js']);
  });

  it('still refuses escaping symlinks and workspaces inside the factory', async () => {
    const tree = factoryTree(FACTORY_ROOT).symlink(path.join(WORKSPACE, 'out'), '/etc');
    expect((await execute(makeTicket(), { tree })).result.error?.code).toBe('workspace_unsafe');
    // Config validation already rejects this; prepareWorkspace refuses it again (defence in depth).
    const inside = factoryTree(FACTORY_ROOT).mkdir(path.join(FACTORY_ROOT, 'src', 'ws'));
    const config = { ...factoryConfig(), workspaceDir: path.join(FACTORY_ROOT, 'src', 'ws') };
    const prepared = prepareWorkspace(config, { inspector: inside.inspector(), fs: inside.fileSystem() });
    expect(prepared).toMatchObject({ ok: false, error: { code: 'workspace_unsafe', message: expect.stringContaining('src/') as string } });
  });
});

describe('validation respects the same restrictions', () => {
  it('refuses a workspace whose generated files contain secrets (same check as execution)', async () => {
    const setup = await setupValidation({ files: { ...GOOD_FILES, 'src/config.js': `export const key = \`${FAKE_KEY_BLOCK}\`;\n` } });
    const result = await validateExecution({ ticket: setup.ticket, execution: setup.execution, record: setup.record }, setup.config, validationDeps(setup.tree), { testTimeoutMs: 1000 });
    expect(result.ok && result.value.status).toBe('failed');
    expect(result.ok && result.value.errors[0]).toMatchObject({ code: 'workspace_unsafe', message: expect.stringContaining('src/config.js (private key') as string });
    expect(JSON.stringify(result)).not.toContain('ZmFrZWtleWZha2VrZXk=');
  });

  it('asks the injected engine before reading a file or running a test', async () => {
    const setup = await setupValidation();
    const reads: string[] = [];
    const tests = fakeTests();
    const strict: SafetyEngine = {
      ...defaultSafetyEngine,
      evaluate: (op) =>
        op.kind === 'file_access' && op.path === 'package.json'
          ? { policyId: 'files.sensitive', decision: 'blocked', reason: 'Test refusal.', action: 'None.' }
          : op.kind === 'test_run'
            ? { policyId: 'tests.execution', decision: 'blocked', reason: 'Tests are off in this test.', action: 'None.' }
            : defaultSafetyEngine.evaluate(op),
    };
    const reader = createWorkspaceReader(setup.tree.readerFs());
    const deps = validationDeps(setup.tree, { safety: strict, tests, reader: { read: (root, rel, max) => (reads.push(rel), reader.read(root, rel, max)) } });
    const result = await validateExecution({ ticket: setup.ticket, execution: setup.execution, record: setup.record }, setup.config, deps, { runTests: true, testTimeoutMs: 1000 });
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.checks.find((c) => c.id === 'file:package.json')).toMatchObject({ status: 'failed', message: 'Not read (files.sensitive): Test refusal.' });
    // Read once, by the workspace secret scan in prepareWorkspace; the file inspection did not read it.
    expect(reads.filter((r) => r === 'package.json')).toHaveLength(1);
    expect(tests.calls).toHaveLength(0);
    expect(result.value.tests[0]).toMatchObject({ status: 'not_run', reason: 'Not run: Tests are off in this test.' });
    expect(result.value.status).toBe('failed');
  });

  it('uses the default engine for the existing behaviour', async () => {
    const setup = await setupValidation();
    const result = await validateExecution({ ticket: setup.ticket, execution: setup.execution, record: setup.record }, setup.config, validationDeps(setup.tree), { runTests: true, testTimeoutMs: 1000 });
    expect(result.ok && result.value.status).toBe('passed');
    expect(createSafetyEngine().evaluate({ kind: 'test_run', file: 'tests/csv.test.js', enabled: true, screeningReasons: [] }).decision).toBe('allowed');
  });
});

describe('Claude Code permissions are not weakened', () => {
  const ticket = makeTicket();
  const roleOf = (args: readonly string[]): ClaudeRole => (args[0] === '--version' ? 'version' : args.includes('--restricted') ? 'execution' : 'planning');

  it('the executor and the planner only ever start Claude with policy-approved arguments', async () => {
    const plan = await makePlan(ticket);
    const runner = new FakeProcessRunner((req) => (req.args[0] === '--version' ? VERSION_OK : exited(claudeResult({}))));
    const settings = { executable: 'claude', timeoutMs: 60_000, model: 'sonnet', maxBudgetUsd: 2 };
    await createClaudeCodeExecutor({ settings, runner, env: {} }).execute({ ticket, plan, workspaceDir: WORKSPACE });
    await createClaudeCodePlanner({ settings, runner, cwd: '/virtual/tmp', env: {} }).plan({ ticket, platformAreas: [] });
    expect(runner.calls.map((c) => roleOf(c.args))).toEqual(['version', 'execution', 'version', 'planning']);
    for (const call of runner.calls) expect(checkClaudeArgs(roleOf(call.args), call.args).decision).toBe('allowed');
    const exec = runner.calls[1]?.args ?? [];
    expect(exec[exec.indexOf('--tools') + 1]).toBe('Read,Write,Edit,Glob,Grep');
    expect(exec).not.toContain('--dangerously-skip-permissions');
  });

  it('refuses to start Claude when the arguments would break the policy', async () => {
    const plan = await makePlan(ticket);
    const runner = new FakeProcessRunner((req) => (req.args[0] === '--version' ? VERSION_OK : exited(claudeResult({}))));
    // A negative budget turns into "--max-budget-usd -1", which the policy refuses.
    const settings = { executable: 'claude', timeoutMs: 60_000, maxBudgetUsd: -1 };
    const executed = await createClaudeCodeExecutor({ settings, runner, env: {} }).execute({ ticket, plan, workspaceDir: WORKSPACE });
    expect(executed).toMatchObject({ ok: false, error: { kind: 'process_error', retryable: false, message: expect.stringContaining('Refusing to start Claude Code (claude.permissions)') as string } });
    const planned = await createClaudeCodePlanner({ settings, runner, cwd: '/virtual/tmp', env: {} }).plan({ ticket, platformAreas: [] });
    expect(planned.ok).toBe(false);
    expect(runner.calls.filter((c) => c.args[0] === '-p')).toHaveLength(0);
  });
});
