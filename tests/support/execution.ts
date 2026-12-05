import path from 'node:path';
import { loadConfig } from '../../src/factory/config.js';
import type { ExecutionDeps } from '../../src/factory/execution/service.js';
import type { ExecutionPort, ExecutionProviderError, ExecutionRequest } from '../../src/factory/execution/port.js';
import { createExecutionIdGenerator } from '../../src/factory/execution/id.js';
import { planTicket } from '../../src/factory/planner/service.js';
import type { ExecutionReport, FactoryConfig, ImplementationPlan, PlanDraft, Ticket } from '../../src/types/index.js';
import { fixedClock, sequenceRandom } from './fakes.js';
import { draftProvider, makeDraft } from './planner.js';
import { makeTicket } from './tickets.js';
import { factoryTree, type MemoryTree } from './workspace.js';

export const FACTORY_ROOT = path.resolve('/virtual/factory');
export const WORKSPACE = path.join(FACTORY_ROOT, 'workspace');

export function factoryConfig(env: Record<string, string> = {}, root = FACTORY_ROOT): FactoryConfig {
  const loaded = loadConfig(root, env);
  if (!loaded.ok) throw new Error(`bad test config: ${JSON.stringify(loaded.issues)}`);
  return loaded.config;
}

/** A validated plan for `ticket` built through the real planner service from a scripted draft. */
export async function makePlan(
  ticket: Ticket = makeTicket(),
  draft: PlanDraft = makeDraft(),
): Promise<ImplementationPlan> {
  const result = await planTicket(ticket, { provider: draftProvider(draft), clock: fixedClock('2026-12-05T10:00:00.000Z') });
  if (!result.ok) throw new Error(`planning failed in test: ${result.error.message}`);
  return result.value;
}

/** A completion report for the default plan (steps S1, S2). */
export function makeReport(overrides: Partial<Record<keyof ExecutionReport, unknown>> = {}): ExecutionReport {
  return {
    status: 'completed',
    summary: 'Added the CSV writer and its tests.',
    steps: [
      { stepId: 'S1', status: 'completed', notes: 'Wrote src/csv.ts.' },
      { stepId: 'S2', status: 'completed', notes: 'Wrote tests/csv.test.ts.' },
    ],
    filesChanged: [
      { path: 'src/csv.ts', change: 'created' },
      { path: 'tests/csv.test.ts', change: 'created' },
    ],
    blockers: [],
    ...overrides,
  } as ExecutionReport;
}

export interface FakeExecutor extends ExecutionPort {
  readonly calls: ExecutionRequest[];
}

/**
 * An executor scripted by the test. `act` may change the in-memory tree (to
 * simulate Claude editing files) and returns the provider's raw output.
 */
export function fakeExecutor(
  act: (request: ExecutionRequest) => unknown,
  name = 'fake-executor',
): FakeExecutor {
  const calls: ExecutionRequest[] = [];
  return {
    name,
    calls,
    execute(request) {
      calls.push(request);
      return Promise.resolve().then(() => act(request)) as ReturnType<ExecutionPort['execute']>;
    },
  };
}

/** An executor that writes the default report's two files and reports success. */
export function succeedingExecutor(tree: MemoryTree, report: unknown = makeReport()): FakeExecutor {
  return fakeExecutor((req) => {
    tree.write(path.join(req.workspaceDir, 'src', 'csv.ts'), 'export const csv = 1;');
    tree.write(path.join(req.workspaceDir, 'tests', 'csv.test.ts'), 'test');
    return { ok: true, value: { report, notes: [] } };
  });
}

export function failingExecutor(error: ExecutionProviderError): FakeExecutor {
  return fakeExecutor(() => ({ ok: false, error }));
}

export function executionDeps(tree: MemoryTree, executor: ExecutionPort): ExecutionDeps {
  const clock = fixedClock('2026-12-05T11:00:00.000Z');
  return {
    executor,
    inspector: tree.inspector(),
    fs: tree.fileSystem(),
    clock,
    generateId: createExecutionIdGenerator({ clock, random: sequenceRandom([1, 2, 3, 4, 5, 6]) }),
  };
}

/** A virtual factory with an empty workspace, and everything executePlan needs. */
export async function setup(options: { tree?: MemoryTree; env?: Record<string, string> } = {}) {
  const tree = options.tree ?? factoryTree(FACTORY_ROOT);
  const ticket = makeTicket();
  const plan = await makePlan(ticket);
  return { tree, ticket, plan, config: factoryConfig(options.env) };
}
