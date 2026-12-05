import path from 'node:path';
import type { ProcessOutcome } from '../../src/adapters/process.js';
import { createWorkspaceReader } from '../../src/adapters/validation/workspace-reader.js';
import { buildExecutionRecord } from '../../src/factory/execution/record.js';
import { WORKSPACE_SNAPSHOT_OPTIONS } from '../../src/factory/execution/workspace.js';
import { formatEvidenceDeclaration } from '../../src/factory/validation/evidence-declaration.js';
import { createValidationIdGenerator } from '../../src/factory/validation/id.js';
import type { SyntaxCheckRequest, SyntaxCheckerPort, SyntaxOutcome, TestRunRequest, TestRunnerPort } from '../../src/factory/validation/port.js';
import type { ValidationDeps } from '../../src/factory/validation/service.js';
import type { ExecutionRecord, ExecutionResult, ImplementationPlan, ObservedFileChanges, Ticket } from '../../src/types/index.js';
import { FACTORY_ROOT, WORKSPACE, factoryConfig, makePlan } from './execution.js';
import { exited } from './process.js';
import { fixedClock, sequenceRandom } from './fakes.js';
import { makeTicket } from './tickets.js';
import { factoryTree, type MemoryTree } from './workspace.js';

export const EXEC_ID = 'E-20261205-0a0b0c0d0e0f';
/** The ticket of every setupValidation() fixture, so scripted test output can declare evidence for it. */
export const VALIDATION_TICKET_ID = 'T-20261205-00000000ac0e';

/** A test name declaring acceptance evidence, e.g. "[evidence T-... AC1] exports filtered rows". */
export function ev(criterionIds: string | readonly string[], text: string, ticketId: string = VALIDATION_TICKET_ID): string {
  return `${formatEvidenceDeclaration(ticketId, typeof criterionIds === 'string' ? [criterionIds] : criterionIds)} ${text}`;
}
export const VALIDATION_ID = 'V-20261205-010203040506';

/** A valid ExecutionResult that observed `files` changed in the virtual workspace. */
export function makeExecutionResult(files: ObservedFileChanges, plan: ImplementationPlan, overrides: Partial<Record<keyof ExecutionResult, unknown>> = {}): ExecutionResult {
  return {
    schemaVersion: 1,
    executionId: EXEC_ID,
    ticketId: plan.ticket.id,
    status: 'completed',
    provider: 'claude-code',
    planGeneratedBy: plan.generatedBy.provider,
    startedAt: '2026-12-05T11:00:00.000Z',
    completedAt: '2026-12-05T11:05:00.000Z',
    workspace: WORKSPACE,
    summary: 'Claude says everything works perfectly and all tests pass.',
    completedSteps: plan.steps.map((s) => s.id),
    failedSteps: [],
    blockedSteps: [],
    unfinishedSteps: [],
    stepReports: plan.steps.map((s) => ({ stepId: s.id, status: 'completed', notes: 'Done and fully tested.' })),
    files,
    blockers: [],
    diagnostics: [],
    independentValidation: 'not_performed',
    ...overrides,
  } as ExecutionResult;
}

/** A JavaScript implementation and node:test file for the default plan (AC1, AC2). */
export const GOOD_FILES: Readonly<Record<string, string>> = {
  'src/csv.js': "export function toCsv(rows) {\n  return rows.map((r) => r.join(',')).join('\\n');\n}\n",
  'tests/csv.test.js':
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { toCsv } from '../src/csv.js';\n\n" +
    `test('${ev('AC1', 'exports filtered rows')}', () => { assert.equal(toCsv([['a', 'b']]), 'a,b'); });\n` +
    `test('${ev('AC2', 'uses UTF-8')}', () => { assert.equal(toCsv([['é']]), 'é'); });\n`,
  'package.json': '{\n  "type": "module",\n  "scripts": { "test": "node --test" }\n}\n',
};

export interface ValidationSetup {
  readonly tree: MemoryTree;
  readonly ticket: Ticket;
  readonly plan: ImplementationPlan;
  readonly execution: ExecutionResult;
  readonly record: ExecutionRecord;
  readonly config: ReturnType<typeof factoryConfig>;
}

/**
 * A virtual factory whose workspace holds `files` (all created by the
 * execution), with a matching execution result and record.
 */
export async function setupValidation(options: {
  files?: Readonly<Record<string, string>>;
  tree?: MemoryTree;
  changes?: ObservedFileChanges;
  executionOverrides?: Partial<Record<keyof ExecutionResult, unknown>>;
  recordManifest?: boolean;
} = {}): Promise<ValidationSetup> {
  const tree = options.tree ?? factoryTree(FACTORY_ROOT);
  const files = options.files ?? GOOD_FILES;
  for (const [rel, content] of Object.entries(files)) tree.write(path.join(WORKSPACE, rel), content);
  const ticket = makeTicket({ id: VALIDATION_TICKET_ID });
  const plan = await makePlan(ticket);
  const changes = options.changes ?? { created: Object.keys(files).sort(), modified: [], deleted: [] };
  const execution = makeExecutionResult(changes, plan, options.executionOverrides);
  const snapshot = tree.inspector().snapshot(WORKSPACE, WORKSPACE_SNAPSHOT_OPTIONS);
  const record = buildExecutionRecord(execution, plan, options.recordManifest === false || !snapshot.ok ? null : snapshot.value);
  return { tree, ticket, plan, execution, record, config: factoryConfig() };
}

export interface FakeSyntax extends SyntaxCheckerPort {
  readonly calls: SyntaxCheckRequest[];
}

/** JavaScript/TypeScript "parser": a file containing "@@syntax-error@@" is invalid. */
export function fakeSyntax(respond?: (request: SyntaxCheckRequest) => SyntaxOutcome): FakeSyntax {
  const calls: SyntaxCheckRequest[] = [];
  return {
    calls,
    check(request) {
      calls.push(request);
      if (respond) return Promise.resolve(respond(request));
      return Promise.resolve(
        request.content.includes('@@syntax-error@@')
          ? { status: 'invalid', checker: 'fake parser', message: 'SyntaxError: Unexpected token', line: 1 }
          : { status: 'valid', checker: 'fake parser' },
      );
    },
  };
}

export interface FakeTests extends TestRunnerPort {
  readonly calls: TestRunRequest[];
}

export function tap(cases: readonly (readonly [string, boolean])[]): string {
  return ['TAP version 13', ...cases.map(([name, ok], i) => `${ok ? 'ok' : 'not ok'} ${i + 1} - ${name}`), `1..${cases.length}`].join('\n');
}

/** A test runner whose process outcomes are scripted; by default every case in the file passes. */
export function fakeTests(respond?: (request: TestRunRequest, tree?: MemoryTree) => ProcessOutcome, tree?: MemoryTree): FakeTests {
  const calls: TestRunRequest[] = [];
  return {
    calls,
    isolationNotes: ['fake runner: nothing is executed'],
    run(request) {
      calls.push(request);
      const outcome = respond ? respond(request, tree) : exited(tap([[ev('AC1', 'exports filtered rows'), true], [ev('AC2', 'uses UTF-8'), true]]));
      return Promise.resolve({ command: ['/virtual/bin/node', '--permission', request.file], outcome });
    },
  };
}

export function validationDeps(tree: MemoryTree, overrides: Partial<ValidationDeps> = {}): ValidationDeps {
  const clock = fixedClock('2026-12-05T12:00:00.000Z');
  return {
    inspector: tree.inspector(),
    fs: tree.fileSystem(),
    reader: createWorkspaceReader(tree.readerFs()),
    syntax: fakeSyntax(),
    tests: fakeTests(),
    clock,
    generateId: createValidationIdGenerator({ clock, random: sequenceRandom([1, 2, 3, 4, 5, 6]) }),
    ...overrides,
  };
}
