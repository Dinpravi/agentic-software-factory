import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { executePlan } from '../../src/factory/execution/service.js';
import { validateExecutionResult } from '../../src/factory/execution/validation.js';
import {
  FACTORY_ROOT,
  WORKSPACE,
  executionDeps,
  failingExecutor,
  fakeExecutor,
  makePlan,
  makeReport,
  setup,
  succeedingExecutor,
  type FakeExecutor,
} from '../support/execution.js';
import { vagueTicketFields } from '../support/planner.js';
import { makeTicket } from '../support/tickets.js';
import { MemoryTree, factoryTree } from '../support/workspace.js';
import { createRuleBasedPlanner } from '../../src/factory/planner/rule-based-provider.js';
import { planTicket } from '../../src/factory/planner/service.js';
import { fixedClock } from '../support/fakes.js';

async function run(executorFor: (tree: MemoryTree) => FakeExecutor, options: Parameters<typeof setup>[0] = {}, signal?: AbortSignal) {
  const { tree, ticket, plan, config } = await setup(options);
  const executor = executorFor(tree);
  const result = await executePlan({ ticket, plan }, config, executionDeps(tree, executor), signal ? { signal } : {});
  if (!result.ok) throw new Error(`executePlan failed: ${result.error.message}`);
  return { result: result.value, tree, executor, plan, ticket };
}

describe('executePlan: success', () => {
  it('is completed when the report matches the observed changes', async () => {
    const { result, tree } = await run((t) => succeedingExecutor(t));
    expect(result).toMatchObject({
      schemaVersion: 1,
      executionId: 'E-20261205-010203040506',
      status: 'completed',
      provider: 'fake-executor',
      planGeneratedBy: 'fake',
      workspace: WORKSPACE,
      completedSteps: ['S1', 'S2'],
      unfinishedSteps: [],
      files: { created: ['src/csv.ts', 'tests/csv.test.ts'], modified: [], deleted: [] },
      independentValidation: 'not_performed',
      startedAt: '2026-12-05T11:00:00.000Z',
    });
    expect(result.error).toBeUndefined();
    expect(tree.has(path.join(WORKSPACE, 'src', 'csv.ts'))).toBe(true);
    expect(validateExecutionResult(result).ok).toBe(true);
  });

  it('passes copies of the validated ticket and plan and the canonical workspace', async () => {
    const { executor, plan, ticket } = await run((t) => succeedingExecutor(t));
    const request = executor.calls[0];
    expect(request?.workspaceDir).toBe(WORKSPACE);
    expect(request?.plan).toEqual(plan);
    expect(request?.plan).not.toBe(plan);
    expect(request?.ticket).toEqual(ticket);
  });

  it('records modified and deleted files', async () => {
    const tree = factoryTree(FACTORY_ROOT).write(path.join(WORKSPACE, 'old.ts'), 'a').write(path.join(WORKSPACE, 'edit.ts'), 'a');
    const report = makeReport({ filesChanged: [{ path: 'edit.ts', change: 'modified' }, { path: 'old.ts', change: 'deleted' }] });
    const { result } = await run(
      () =>
        fakeExecutor((req) => {
          tree.write(path.join(req.workspaceDir, 'edit.ts'), 'b').remove(path.join(req.workspaceDir, 'old.ts'));
          return { ok: true, value: { report, notes: [] } };
        }),
      { tree },
    );
    expect(result.status).toBe('completed');
    expect(result.files).toEqual({ created: [], modified: ['edit.ts'], deleted: ['old.ts'] });
  });

  it('never reports completed just because the provider succeeded without changing anything', async () => {
    const { result } = await run(() => fakeExecutor(() => ({ ok: true, value: { report: makeReport(), notes: [] } })));
    expect(result.status).toBe('failed');
    expect(result.diagnostics.join('\n')).toMatch(/provider reported "completed", but the result is "failed"/);
  });

  it('is partially_completed when only some steps were done', async () => {
    const report = makeReport({ status: 'partially_completed', steps: [{ stepId: 'S1', status: 'completed', notes: '' }, { stepId: 'S2', status: 'blocked', notes: 'cannot run tests' }], blockers: ['Cannot run tests without a shell.'] });
    const { result } = await run((t) => succeedingExecutor(t, report));
    expect(result).toMatchObject({ status: 'partially_completed', completedSteps: ['S1'], blockedSteps: ['S2'], blockers: ['Cannot run tests without a shell.'] });
  });

  it('carries reported local stand-ins into the result, and omits the field when there are none', async () => {
    const standIns = ['CRM: src/crm-stand-in.ts, in-memory store with fictional accounts'];
    const { result } = await run((t) => succeedingExecutor(t, makeReport({ standIns })));
    expect(result).toMatchObject({ status: 'completed', standIns });
    expect(validateExecutionResult(result).ok).toBe(true);

    const none = await run((t) => succeedingExecutor(t, makeReport({ standIns: [] })));
    expect(none.result.status).toBe('completed');
    expect('standIns' in none.result).toBe(false);
  });

  it('includes provider notes such as permission denials in diagnostics', async () => {
    const { result } = await run((tree) =>
      fakeExecutor((req) => {
        tree.write(path.join(req.workspaceDir, 'src', 'csv.ts'), 'x').write(path.join(req.workspaceDir, 'tests', 'csv.test.ts'), 'x');
        return { ok: true, value: { report: makeReport(), notes: ['Claude Code refused 1 tool call(s) outside its permissions: Write ../x.'] } };
      }),
    );
    expect(result.diagnostics).toContain('Claude Code refused 1 tool call(s) outside its permissions: Write ../x.');
  });
});

describe('executePlan: provider-reported usage', () => {
  const executorWithUsage = (tree: MemoryTree, usage: unknown) =>
    fakeExecutor((req) => {
      tree.write(path.join(req.workspaceDir, 'src', 'csv.ts'), 'export const csv = 1;');
      tree.write(path.join(req.workspaceDir, 'tests', 'csv.test.ts'), 'test');
      return { ok: true, value: { report: makeReport(), notes: [], usage } };
    });

  it('records the usage the provider reported, keeping only plausible numbers', async () => {
    const { result } = await run((t) => executorWithUsage(t, { source: 'provider_reported', costUsd: 0.25, inputTokens: 100, outputTokens: -5, numTurns: 1.5 }));
    expect(result.usage).toEqual({ source: 'provider_reported', costUsd: 0.25, inputTokens: 100 });
    expect(validateExecutionResult(result).ok).toBe(true);
  });

  it('records no usage when none was reported', async () => {
    const { result } = await run((t) => succeedingExecutor(t));
    expect(result.usage).toBeUndefined();
    const { result: junk } = await run((t) => executorWithUsage(t, 'free'));
    expect(junk.usage).toBeUndefined();
  });
});

describe('executePlan: refusals before execution', () => {
  it('returns needs_clarification for a plan that is not ready, without touching the workspace or provider', async () => {
    const ticket = makeTicket(vagueTicketFields());
    const planned = await planTicket(ticket, { provider: createRuleBasedPlanner(), clock: fixedClock() });
    if (!planned.ok) throw new Error('plan failed');
    expect(planned.value.status).toBe('needs_clarification');
    const tree = factoryTree(FACTORY_ROOT).remove(WORKSPACE); // would block if inspected
    const executor = fakeExecutor(() => {
      throw new Error('must not run');
    });
    const { config } = await setup();
    const result = await executePlan({ ticket, plan: planned.value }, config, executionDeps(tree, executor));
    expect(result).toMatchObject({ ok: true, value: { status: 'needs_clarification', unfinishedSteps: [] } });
    expect(result.ok && result.value.diagnostics[0]).toMatch(/needs clarification, so nothing was executed/);
    expect(executor.calls).toHaveLength(0);
  });

  it('returns invalid_input for a ticket/plan pair that fails validation', async () => {
    const { tree, config, plan } = await setup();
    const executor = succeedingExecutor(tree);
    const result = await executePlan({ ticket: { nope: true }, plan }, config, executionDeps(tree, executor));
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(executor.calls).toHaveLength(0);
  });

  it('is blocked when the workspace is unsafe, without running the provider', async () => {
    const tree = factoryTree(FACTORY_ROOT).symlink(path.join(WORKSPACE, 'escape'), '../src');
    const { result, executor } = await run((t) => succeedingExecutor(t), { tree });
    expect(result).toMatchObject({ status: 'blocked', error: { code: 'workspace_unsafe' } });
    expect(executor.calls).toHaveLength(0);
  });

  it('is blocked when the workspace is missing', async () => {
    const tree = factoryTree(FACTORY_ROOT).remove(WORKSPACE);
    const { result } = await run((t) => succeedingExecutor(t), { tree });
    expect(result).toMatchObject({ status: 'blocked', error: { code: 'workspace_unavailable' } });
  });

  it('is cancelled when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const { result, executor } = await run((t) => succeedingExecutor(t), {}, controller.signal);
    expect(result.status).toBe('cancelled');
    expect(executor.calls).toHaveLength(0);
  });
});

describe('executePlan: failures', () => {
  it.each([
    ['unavailable', 'failed'],
    ['auth', 'failed'],
    ['timeout', 'failed'],
    ['nonzero_exit', 'failed'],
    ['invalid_output', 'failed'],
    ['cancelled', 'cancelled'],
  ] as const)('maps a provider %s failure to %s', async (kind, status) => {
    const { result } = await run(() => failingExecutor({ kind, message: `simulated ${kind}`, retryable: kind === 'timeout' }));
    expect(result).toMatchObject({ status, error: { code: 'provider_failed', kind, message: `simulated ${kind}`, retryable: kind === 'timeout' } });
  });

  it('still lists files a failed run changed', async () => {
    const { result } = await run((tree) =>
      fakeExecutor((req) => {
        tree.write(path.join(req.workspaceDir, 'half.ts'), 'x');
        return { ok: false, error: { kind: 'timeout', message: 'timed out', retryable: true } };
      }),
    );
    expect(result).toMatchObject({ status: 'failed', files: { created: ['half.ts'] } });
    expect(result.diagnostics.join('\n')).toMatch(/workspace was changed before the run ended/);
  });

  it('is failed with invalid_result for a malformed completion report', async () => {
    const { result } = await run((t) => succeedingExecutor(t, { status: 'completed', steps: 'all of them' }));
    expect(result).toMatchObject({ status: 'failed', error: { code: 'invalid_result', retryable: true } });
    expect(result.files.created).toEqual(['src/csv.ts', 'tests/csv.test.ts']);
  });

  it('is failed with unexpected_error when the provider throws', async () => {
    const { result } = await run(() =>
      fakeExecutor(() => {
        throw new Error('boom');
      }),
    );
    expect(result).toMatchObject({ status: 'failed', error: { code: 'unexpected_error', message: expect.stringContaining('boom') } });
  });

  it('fails with factory_modified if protected factory files change, whatever the provider says', async () => {
    const { result } = await run((tree) =>
      fakeExecutor((req) => {
        tree.write(path.join(req.workspaceDir, 'src', 'csv.ts'), 'x').write(path.join(req.workspaceDir, 'tests', 'csv.test.ts'), 'x');
        tree.write(path.join(FACTORY_ROOT, 'src', 'index.ts'), 'tampered');
        return { ok: true, value: { report: makeReport(), notes: [] } };
      }),
    );
    expect(result).toMatchObject({ status: 'failed', error: { code: 'factory_modified', message: expect.stringContaining('src/index.ts') } });
  });

  it('fails with workspace_unsafe if the run leaves a symlink pointing outside', async () => {
    const { result } = await run((tree) =>
      fakeExecutor((req) => {
        tree.write(path.join(req.workspaceDir, 'src', 'csv.ts'), 'x').write(path.join(req.workspaceDir, 'tests', 'csv.test.ts'), 'x');
        tree.symlink(path.join(req.workspaceDir, 'up'), FACTORY_ROOT);
        return { ok: true, value: { report: makeReport(), notes: [] } };
      }),
    );
    expect(result).toMatchObject({ status: 'failed', error: { code: 'workspace_unsafe' } });
  });

  it('fails if the workspace becomes unreadable during the run', async () => {
    const { result } = await run((tree) =>
      fakeExecutor(() => {
        tree.setUnreadable(WORKSPACE);
        return { ok: true, value: { report: makeReport(), notes: [] } };
      }),
    );
    expect(result).toMatchObject({ status: 'failed', error: { code: 'workspace_permission' } });
  });

  it('does not mutate the caller\'s plan', async () => {
    const ticket = makeTicket();
    const plan = await makePlan(ticket);
    const snapshot = structuredClone(plan);
    const { tree, config } = await setup();
    await executePlan({ ticket, plan }, config, executionDeps(tree, fakeExecutor((req) => {
      (req.plan.steps as unknown as unknown[]).length = 0;
      return { ok: false, error: { kind: 'process_error', message: 'x', retryable: false } };
    })));
    expect(plan).toEqual(snapshot);
  });
});
