import type { PlannerPort, PlanningRequest } from '../../src/factory/planner/port.js';
import type { PlanDraft, PlanMethod, Ticket } from '../../src/types/index.js';

/** A valid draft for `makeTicket()` (requirements R1, R2) that would make the plan ready. */
export function makeDraft(overrides: Partial<Record<keyof PlanDraft, unknown>> = {}): PlanDraft {
  return {
    summary: 'Add CSV export',
    platformAreas: {
      areas: [{ area: 'product_data', confidence: 'medium', rationale: 'Exports product rows.', requirementIds: ['R1'] }],
      primary: 'product_data',
    },
    complexity: { level: 'low', rationale: 'Two small requirements in one area.' },
    steps: [
      { id: 'S1', description: 'Add the CSV writer', requirementIds: ['R1', 'R2'], dependsOn: [] },
      { id: 'S2', description: 'Add tests', requirementIds: ['R1', 'R2'], dependsOn: ['S1'] },
    ],
    acceptanceCriteria: [
      { id: 'AC1', description: 'Export filtered rows', requirementIds: ['R1'] },
      { id: 'AC2', description: 'Use UTF-8', requirementIds: ['R2'] },
    ],
    dependencies: [],
    assumptions: [{ id: 'A1', description: 'The existing filter state is available to the export.' }],
    risks: [],
    unresolvedQuestions: [],
    ...overrides,
  } as PlanDraft;
}

export interface FakeProvider extends PlannerPort {
  readonly calls: PlanningRequest[];
}

/**
 * A provider whose response is scripted by the test. `respond` may return a
 * value (used as the provider's raw result), throw, or return a rejected promise.
 */
export function fakeProvider(
  respond: (request: PlanningRequest) => unknown,
  options: { readonly name?: string; readonly method?: PlanMethod } = {},
): FakeProvider {
  const calls: PlanningRequest[] = [];
  return {
    name: options.name ?? 'fake',
    method: options.method ?? 'rule_based',
    calls,
    plan(request) {
      calls.push(request);
      return Promise.resolve().then(() => respond(request)) as ReturnType<PlannerPort['plan']>;
    },
  };
}

/** A provider that always returns `draft`. */
export function draftProvider(draft: unknown = makeDraft()): FakeProvider {
  return fakeProvider(() => ({ ok: true, value: draft }));
}

/** Ticket with no requirements, as the parser produces for vague text. */
export function vagueTicketFields(): Partial<Record<keyof Ticket, unknown>> {
  return {
    title: 'Make it better',
    description: 'Make it better',
    requirements: [],
    status: 'needs_clarification',
    clarification: {
      required: true,
      reasons: [
        { code: 'no_requirements', message: 'No individual requirements could be identified.' },
        { code: 'too_short', message: 'The ticket has fewer than 5 words.' },
      ],
    },
  };
}
