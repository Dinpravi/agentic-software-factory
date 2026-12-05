import { describe, expect, it } from 'vitest';
import {
  MAX_PLAN_ITEMS,
  requiredClarificationCodes,
  validateImplementationPlan,
  validatePlanDraft,
} from '../../src/factory/planner/plan-validation.js';
import type { ImplementationPlan, Ticket } from '../../src/types/index.js';
import { makeDraft } from '../support/planner.js';
import { makeTicket } from '../support/tickets.js';

function makePlan(ticket: Ticket, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const plan: ImplementationPlan = {
    ...makeDraft(),
    schemaVersion: 1,
    ticket: { id: ticket.id, title: ticket.title, status: ticket.status, createdAt: ticket.createdAt },
    clarification: { required: false, reasons: [] },
    status: 'ready',
    createdAt: '2026-12-05T10:00:00.000Z',
    generatedBy: { provider: 'fake', method: 'rule_based' },
  };
  return { ...plan, ...overrides };
}

const DELETE = Symbol('delete');
type Change = readonly [path: string, value: unknown];

/**
 * A deep copy of a valid plan with values set (or deleted, with DELETE) at
 * dotted paths such as "steps.0.id".
 */
function mutated(ticket: Ticket, ...changes: Change[]): Record<string, unknown> {
  const plan = structuredClone(makePlan(ticket));
  for (const [path, value] of changes) {
    const keys = path.split('.');
    let target = plan;
    for (const key of keys.slice(0, -1)) target = target[key] as Record<string, unknown>;
    const last = keys[keys.length - 1] ?? '';
    if (value === DELETE) delete target[last];
    else target[last] = value;
  }
  return plan;
}

function paths(result: { ok: boolean; error?: readonly { path: string }[] }): string[] {
  return result.ok ? [] : (result.error ?? []).map((i) => i.path);
}

describe('validateImplementationPlan', () => {
  const ticket = makeTicket();

  it('accepts a valid plan, with or without its ticket', () => {
    expect(validateImplementationPlan(makePlan(ticket), { ticket })).toEqual({ ok: true, value: makePlan(ticket) });
    expect(validateImplementationPlan(makePlan(ticket)).ok).toBe(true);
  });

  it('accepts a plan that survives a JSON round trip', () => {
    const json = JSON.parse(JSON.stringify(makePlan(ticket))) as unknown;
    expect(validateImplementationPlan(json, { ticket }).ok).toBe(true);
  });

  it.each([null, 'plan', [], 42])('rejects %j', (value) => {
    expect(validateImplementationPlan(value)).toEqual({ ok: false, error: [{ path: '', message: 'plan must be an object' }] });
  });

  // Each case breaks one rule of a valid plan; the listed path must be reported.
  const area = { area: 'product_data', confidence: 'low', rationale: 'x', requirementIds: [] };
  it.each<[string, Change, string]>([
    ['wrong schema version', ['schemaVersion', 2], 'schemaVersion'],
    ['unknown top-level field', ['execute', 'rm -rf /'], 'execute'],
    ['missing summary', ['summary', DELETE], 'summary'],
    ['blank summary', ['summary', '   '], 'summary'],
    ['oversized summary', ['summary', 'x'.repeat(2001)], 'summary'],
    ['ticket reference missing', ['ticket', DELETE], 'ticket'],
    ['bad ticket id', ['ticket.id', '../T-1'], 'ticket.id'],
    ['bad ticket status', ['ticket.status', 'open'], 'ticket.status'],
    ['extra ticket field', ['ticket.description', 'x'], 'ticket.description'],
    ['platformAreas not an object', ['platformAreas', 'webshop'], 'platformAreas'],
    ['areas not an array', ['platformAreas.areas', 'webshop'], 'platformAreas.areas'],
    ['unknown area', ['platformAreas.areas.0.area', 'mobile'], 'platformAreas.areas[0].area'],
    ['duplicate area', ['platformAreas.areas.1', area], 'platformAreas.areas[1].area'],
    ['bad confidence', ['platformAreas.areas.0.confidence', 'certain'], 'platformAreas.areas[0].confidence'],
    ['area without rationale', ['platformAreas.areas.0.rationale', ''], 'platformAreas.areas[0].rationale'],
    ['primary not among areas', ['platformAreas.primary', 'webshop'], 'platformAreas.primary'],
    ['bad complexity level', ['complexity.level', 'trivial'], 'complexity.level'],
    ['complexity without rationale', ['complexity.rationale', DELETE], 'complexity.rationale'],
    ['steps not an array', ['steps', {}], 'steps'],
    ['step not an object', ['steps.0', 'do it'], 'steps[0]'],
    ['bad step id', ['steps.0.id', 'step-1'], 'steps[0].id'],
    ['duplicate step id', ['steps.1.id', 'S1'], 'steps[1].id'],
    ['step without description', ['steps.0.description', ''], 'steps[0].description'],
    ['step citing nothing', ['steps.0.requirementIds', []], 'steps[0].requirementIds'],
    ['step citing a bad id', ['steps.0.requirementIds', ['1']], 'steps[0].requirementIds[0]'],
    ['step citing a duplicate', ['steps.0.requirementIds', ['R1', 'R1']], 'steps[0].requirementIds[1]'],
    ['step depending on itself', ['steps.0.dependsOn', ['S1']], 'steps[0].dependsOn[0]'],
    ['step depending on a later step', ['steps.0.dependsOn', ['S2']], 'steps[0].dependsOn[0]'],
    ['step depending on an unknown step', ['steps.1.dependsOn', ['S9']], 'steps[1].dependsOn[0]'],
    ['step with a command field', ['steps.0.command', 'npm publish'], 'steps[0].command'],
    ['criterion citing nothing', ['acceptanceCriteria.0.requirementIds', []], 'acceptanceCriteria[0].requirementIds'],
    ['bad criterion id', ['acceptanceCriteria.0.id', 'C1'], 'acceptanceCriteria[0].id'],
    ['dependency without evidence', ['dependencies', [{ id: 'D1', description: 'Needs Stripe', requirementIds: [] }]], 'dependencies[0].requirementIds'],
    ['assumption without text', ['assumptions.0.description', ''], 'assumptions[0].description'],
    ['assumption not an object', ['assumptions', ['x']], 'assumptions[0]'],
    ['risk without text', ['risks', [{ id: 'K1', description: '', requirementIds: [] }]], 'risks[0].description'],
    ['question with bad lines', ['unresolvedQuestions', [{ id: 'Q1', question: 'Why?', lines: [0] }]], 'unresolvedQuestions[0].lines'],
    ['question with empty lines', ['unresolvedQuestions', [{ id: 'Q1', question: 'Why?', lines: [] }]], 'unresolvedQuestions[0].lines'],
    ['clarification not an object', ['clarification', true], 'clarification'],
    ['clarification required without reasons', ['clarification.required', true], 'clarification.required'],
    ['unknown clarification code', ['clarification.reasons', [{ code: 'vibes', message: 'x' }]], 'clarification.reasons[0].code'],
    ['bad status', ['status', 'done'], 'status'],
    ['missing generatedBy', ['generatedBy', DELETE], 'generatedBy'],
    ['bad method', ['generatedBy.method', 'ai'], 'generatedBy.method'],
    ['blank provider name', ['generatedBy.provider', ''], 'generatedBy.provider'],
  ])('rejects a plan with %s', (_label, change, path) => {
    expect(paths(validateImplementationPlan(mutated(ticket, change), { ticket }))).toContain(path);
  });

  it('rejects lists longer than the limit', () => {
    const many = Array.from({ length: MAX_PLAN_ITEMS + 1 }, (_, i) => ({ id: `A${i + 1}`, description: 'x' }));
    const plan = mutated(ticket, ['assumptions', many]);
    expect(validateImplementationPlan(plan)).toMatchObject({ ok: false, error: [{ path: 'assumptions' }] });
  });

  it('collects every problem, not just the first', () => {
    const plan = mutated(ticket, ['summary', ''], ['status', 'maybe'], ['steps.0.id', 'x']);
    expect(paths(validateImplementationPlan(plan))).toEqual(expect.arrayContaining(['summary', 'status', 'steps[0].id']));
  });

  describe('ticket reference', () => {
    it('must match the ticket it is validated against', () => {
      const other = makeTicket({ title: 'Something else' });
      const result = validateImplementationPlan(makePlan(ticket), { ticket: other });
      expect(paths(result)).toEqual(expect.arrayContaining(['ticket.id', 'ticket.title']));
    });

    it('rejects requirement ids the ticket does not have', () => {
      const plan = mutated(ticket, ['acceptanceCriteria.0.requirementIds', ['R3']]);
      expect(validateImplementationPlan(plan, { ticket })).toMatchObject({
        ok: false,
        error: [{ path: 'acceptanceCriteria[0].requirementIds[0]', message: '"R3" is not a requirement of the ticket' }],
      });
      // Without the ticket only the format can be checked.
      expect(validateImplementationPlan(plan).ok).toBe(true);
    });
  });

  describe('timestamps', () => {
    it.each(['2026-12-05', '2026-12-05T10:00:00Z', '2026-12-05T10:00:00.000+01:00', 'yesterday', 1765000000000, ''])(
      'rejects createdAt %j',
      (createdAt) => {
        expect(paths(validateImplementationPlan(makePlan(ticket, { createdAt })))).toContain('createdAt');
      },
    );

    it('rejects a plan created before its ticket', () => {
      const result = validateImplementationPlan(makePlan(ticket, { createdAt: '2026-12-05T09:00:00.000Z' }));
      expect(result).toMatchObject({ ok: false, error: [{ path: 'createdAt', message: 'must not be earlier than the ticket was created' }] });
    });

    it('accepts a plan created at the same instant as its ticket', () => {
      expect(validateImplementationPlan(makePlan(ticket, { createdAt: ticket.createdAt })).ok).toBe(true);
    });

    it('rejects a bad ticket timestamp in the reference', () => {
      const plan = mutated(ticket, ['ticket.createdAt', 'soon']);
      expect(paths(validateImplementationPlan(plan))).toContain('ticket.createdAt');
    });
  });

  describe('readiness', () => {
    const notReady = (codes: string[]) => ({
      clarification: { required: true, reasons: codes.map((code) => ({ code, message: 'x' })) },
      status: 'needs_clarification',
    });

    it('rejects "ready" when clarification is required, and the reverse', () => {
      expect(paths(validateImplementationPlan(makePlan(ticket, { ...notReady(['unresolved_questions']), status: 'ready' })))).toContain('status');
      expect(paths(validateImplementationPlan(makePlan(ticket, { status: 'needs_clarification' })))).toContain('status');
    });

    it.each<[string, Record<string, unknown>, string]>([
      ['no steps', { steps: [] }, 'no_implementation_steps'],
      ['no acceptance criteria', { acceptanceCriteria: [] }, 'no_acceptance_criteria'],
      ['open questions', { unresolvedQuestions: [{ id: 'Q1', question: 'Which format?' }] }, 'unresolved_questions'],
    ])('rejects a "ready" plan with %s', (_label, overrides, code) => {
      expect(validateImplementationPlan(makePlan(ticket, overrides))).toMatchObject({
        ok: false,
        error: [{ path: 'clarification.reasons', message: `must include "${code}"` }],
      });
    });

    it('rejects a "ready" plan for a ticket that needs clarification', () => {
      const unclear = makeTicket({ status: 'needs_clarification' });
      const plan = makePlan(unclear);
      expect(validateImplementationPlan(plan, { ticket: unclear })).toMatchObject({
        ok: false,
        error: [{ path: 'clarification.reasons', message: 'must include "ticket_needs_clarification"' }],
      });
    });

    it('rejects a "ready" plan for a ticket without requirements when the ticket is known', () => {
      const empty = makeTicket({ requirements: [] });
      const plan = makePlan(empty, { steps: [], acceptanceCriteria: [], platformAreas: { areas: [] } });
      const result = validateImplementationPlan(plan, { ticket: empty });
      const messages = result.ok ? [] : result.error.map((i) => i.message);
      expect(messages).toEqual(expect.arrayContaining(['must include "no_requirements"', 'must include "no_acceptance_criteria"']));
    });

    it('accepts a consistent needs_clarification plan', () => {
      const plan = makePlan(ticket, { steps: [], ...notReady(['no_implementation_steps']) });
      expect(validateImplementationPlan(plan, { ticket }).ok).toBe(true);
    });
  });
});

describe('validatePlanDraft', () => {
  const ticket = makeTicket();

  it('accepts a valid draft and rejects plan-only fields', () => {
    expect(validatePlanDraft(makeDraft(), ticket).ok).toBe(true);
    expect(paths(validatePlanDraft({ ...makeDraft(), status: 'ready' }, ticket))).toEqual(['status']);
  });

  it('allows empty dependencies, risks, questions and areas', () => {
    const draft = makeDraft({ dependencies: [], risks: [], unresolvedQuestions: [], platformAreas: { areas: [] } });
    expect(validatePlanDraft(draft, ticket).ok).toBe(true);
  });

  it('checks references against the ticket', () => {
    const draft = makeDraft({ dependencies: [{ id: 'D1', description: 'x', requirementIds: ['R7'] }] });
    expect(paths(validatePlanDraft(draft, ticket))).toEqual(['dependencies[0].requirementIds[0]']);
  });
});

describe('requiredClarificationCodes', () => {
  const facts = { ticketStatus: 'new' as const, ticketNeedsClarification: false, requirementCount: 2 };

  it('is empty for a complete plan of a clear ticket', () => {
    expect(requiredClarificationCodes(facts, makeDraft())).toEqual([]);
  });

  it('lists every missing piece in a fixed order', () => {
    const draft = makeDraft({ steps: [], acceptanceCriteria: [], unresolvedQuestions: [{ id: 'Q1', question: '?' }] });
    expect(
      requiredClarificationCodes({ ticketStatus: 'needs_clarification', ticketNeedsClarification: true, requirementCount: 0 }, draft),
    ).toEqual(['ticket_needs_clarification', 'no_requirements', 'no_implementation_steps', 'no_acceptance_criteria', 'unresolved_questions']);
  });

  it('skips the requirement check when the count is unknown', () => {
    expect(requiredClarificationCodes({ ...facts, requirementCount: undefined }, makeDraft())).toEqual([]);
  });
});
