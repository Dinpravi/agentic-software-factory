import path from 'node:path';
import { createReportIdGenerator } from '../../src/factory/reporting/id.js';
import type { ReportDeps } from '../../src/factory/reporting/service.js';
import { RunsRepository } from '../../src/factory/runs/repository.js';
import { FileTicketRepository } from '../../src/factory/tickets/repository.js';
import { createValidationIdGenerator } from '../../src/factory/validation/id.js';
import { validateExecution } from '../../src/factory/validation/service.js';
import type { TestRunRequest } from '../../src/factory/validation/port.js';
import type { ProcessOutcome } from '../../src/adapters/process.js';
import { defaultSafetyEngine } from '../../src/safety/engine.js';
import type { ExecutionResult, ValidationResult } from '../../src/types/index.js';
import { FACTORY_ROOT } from './execution.js';
import { MemoryFileStorage, fixedClock, sequenceRandom } from './fakes.js';
import { fakeTests, setupValidation, validationDeps, type ValidationSetup } from './validation.js';

export const TICKETS = path.join(FACTORY_ROOT, 'tickets');
export const RUNS = path.join(FACTORY_ROOT, 'runs');

export interface ReportFixture {
  readonly setup: ValidationSetup;
  readonly storage: MemoryFileStorage;
  readonly runs: RunsRepository;
}

/**
 * A virtual factory with a stored ticket and (optionally) its execution
 * result and record, all in a MemoryFileStorage. Nothing touches the disk.
 */
export async function reportFixture(options: {
  executionOverrides?: Partial<Record<keyof ExecutionResult, unknown>>;
  saveExecution?: boolean;
  saveRecord?: boolean;
  setup?: ValidationSetup;
} = {}): Promise<ReportFixture> {
  const setup = options.setup ?? (await setupValidation(options.executionOverrides ? { executionOverrides: options.executionOverrides } : {}));
  const storage = new MemoryFileStorage([TICKETS, RUNS]);
  storage.seed(path.join(TICKETS, `${setup.ticket.id}.json`), JSON.stringify(setup.ticket));
  const runs = new RunsRepository(storage, RUNS);
  if (options.saveExecution !== false) expectOk(runs.saveExecutionResult(setup.execution));
  if (options.saveRecord !== false && options.saveExecution !== false) expectOk(runs.saveExecutionRecord(setup.record));
  return { setup, storage, runs };
}

function expectOk(result: { ok: boolean }): void {
  if (!result.ok) throw new Error(`fixture save failed: ${JSON.stringify(result)}`);
}

/**
 * Runs the real validation service on the fixture (fake syntax checker and
 * test runner, scripted outcomes) and stores the genuine ValidationResult.
 */
export async function validateFixture(
  fixture: ReportFixture,
  options: { respond?: (request: TestRunRequest) => ProcessOutcome; runTests?: boolean; idBytes?: number[]; at?: string } = {},
): Promise<ValidationResult> {
  const { setup } = fixture;
  const clock = fixedClock(options.at ?? '2026-12-05T12:00:00.000Z');
  const deps = validationDeps(setup.tree, {
    ...(options.respond ? { tests: fakeTests(options.respond) } : {}),
    clock,
    generateId: createValidationIdGenerator({ clock, random: sequenceRandom(options.idBytes ?? [1, 2, 3, 4, 5, 6]) }),
  });
  const result = await validateExecution(
    { ticket: setup.ticket, execution: setup.execution, record: setup.record },
    setup.config,
    deps,
    { runTests: options.runTests ?? true, testTimeoutMs: 60_000 },
  );
  if (!result.ok) throw new Error(`validation errored: ${result.error.message}`);
  expectOk(fixture.runs.saveValidationResult(result.value));
  return result.value;
}

/** Report dependencies reading from the fixture's storage through the real repositories. */
export function reportDeps(storage: MemoryFileStorage, overrides: Partial<ReportDeps> = {}): ReportDeps {
  const tickets = new FileTicketRepository(storage, TICKETS);
  const runs = new RunsRepository(storage, RUNS);
  const clock = fixedClock('2026-12-05T13:00:00.000Z');
  return {
    sources: {
      getTicket: (id) => tickets.get(id),
      findExecutions: (id) => runs.findExecutions(id),
      getExecutionResult: (id) => runs.getExecutionResult(id),
      getExecutionRecord: (id, ticket) => runs.getExecutionRecord(id, ticket),
      findValidations: (id) => runs.findValidations(id),
    },
    safety: defaultSafetyEngine,
    clock,
    generateId: createReportIdGenerator({ clock, random: sequenceRandom([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff]) }),
    ...overrides,
  };
}

export const REPORT_ID = 'RPT-20261205-aabbccddeeff';
