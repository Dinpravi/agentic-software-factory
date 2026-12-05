import { describe, expect, it } from 'vitest';
import { describePlannerError, type PlannerError } from '../../src/factory/planner/errors.js';
import { validateImplementationPlan } from '../../src/factory/planner/plan-validation.js';
import { planTicket } from '../../src/factory/planner/service.js';
import { PLATFORM_AREAS, type ImplementationPlan } from '../../src/types/index.js';
import { fixedClock } from '../support/fakes.js';
import { draftProvider, fakeProvider, makeDraft, vagueTicketFields } from '../support/planner.js';
import { makeTicket } from '../support/tickets.js';

const NOW = '2026-12-05T10:00:00.000Z';
const clock = fixedClock(NOW);

async function planOk(input: unknown, provider = draftProvider()): Promise<ImplementationPlan> {
  const result = await planTicket(input, { provider, clock });
  if (!result.ok) throw new Error(describePlannerError(result.error));
  return result.value;
}

async function planErr(input: unknown, provider = draftProvider()): Promise<PlannerError> {
  const result = await planTicket(input, { provider, clock });
  if (result.ok) throw new Error('expected planning to fail');
  return result.error;
}

describe('planTicket: valid tickets', () => {
  it('builds a ready plan that references the ticket and records provider and time', async () => {
    const ticket = makeTicket();
    const plan = await planOk(ticket);
    expect(plan).toMatchObject({
      schemaVersion: 1,
      ticket: { id: ticket.id, title: ticket.title, status: 'new', createdAt: ticket.createdAt },
      summary: 'Add CSV export',
      status: 'ready',
      clarification: { required: false, reasons: [] },
      createdAt: NOW,
      generatedBy: { provider: 'fake', method: 'rule_based' },
    });
    expect(plan.steps).toEqual(makeDraft().steps);
    expect(validateImplementationPlan(plan, { ticket }).ok).toBe(true);
  });

  it('records a model provider as such', async () => {
    const provider = fakeProvider(() => ({ ok: true, value: makeDraft() }), { name: 'future-model', method: 'model' });
    expect((await planOk(makeTicket(), provider)).generatedBy).toEqual({ provider: 'future-model', method: 'model' });
  });

  it('gives the provider a copy of the ticket and the 10 platform areas', async () => {
    const ticket = makeTicket();
    const snapshot = structuredClone(ticket);
    const provider = fakeProvider((req) => {
      (req.ticket.requirements as unknown[]).length = 0; // a misbehaving provider
      return { ok: true, value: makeDraft() };
    });
    await planTicket(ticket, { provider, clock });
    expect(ticket).toEqual(snapshot);
    expect(provider.calls[0]?.platformAreas).toBe(PLATFORM_AREAS);
    expect(provider.calls[0]?.platformAreas).toHaveLength(10);
  });

  it('passes a cancellation signal through to the provider', async () => {
    const provider = draftProvider();
    const controller = new AbortController();
    await planTicket(makeTicket(), { provider, clock }, { signal: controller.signal });
    expect(provider.calls[0]?.signal).toBe(controller.signal);
  });

  it('is not affected by a provider changing its draft after returning it', async () => {
    const draft = makeDraft();
    const provider = fakeProvider(() => {
      setTimeout(() => (draft.steps as unknown[]).splice(0), 0);
      return { ok: true, value: draft };
    });
    const plan = await planOk(makeTicket(), provider);
    await new Promise((r) => setTimeout(r, 1));
    expect(plan.steps).toHaveLength(2);
  });
});

describe('planTicket: invalid input', () => {
  it.each([
    ['null', null],
    ['a string', 'Add CSV export'],
    ['an array', []],
    ['a ticket missing its id', { ...makeTicket(), id: undefined }],
    ['a ticket with a bad timestamp', makeTicket({ createdAt: '2026-12-05' })],
    ['a ticket with a broken requirement', makeTicket({ requirements: [{ id: 'X', text: '', line: 0, source: 'list' }] })],
  ])('rejects %s without calling the provider', async (_label, input) => {
    const provider = draftProvider();
    const error = await planErr(input, provider);
    expect(error.code).toBe('invalid_input');
    expect(error.issues?.length).toBeGreaterThan(0);
    expect(provider.calls).toHaveLength(0);
  });

  it('rejects a ticket that is already done', async () => {
    const error = await planErr(makeTicket({ status: 'done' }));
    expect(error).toMatchObject({ code: 'invalid_input', issues: [{ path: 'status' }] });
    expect(error.message).toMatch(/status "done"/);
  });

  it.each(['new', 'needs_clarification', 'in_progress', 'failed'])('accepts a ticket with status %s', async (status) => {
    const result = await planTicket(makeTicket({ status }), { provider: draftProvider(), clock });
    expect(result.ok).toBe(true);
  });
});

describe('planTicket: clarification and readiness', () => {
  it('never marks a plan ready when the ticket needs clarification', async () => {
    const ticket = makeTicket({
      status: 'needs_clarification',
      clarification: { required: true, reasons: [{ code: 'open_questions', message: 'Open questions.', lines: [3] }] },
    });
    const plan = await planOk(ticket); // the provider's draft alone would be ready
    expect(plan.status).toBe('needs_clarification');
    expect(plan.clarification.reasons.map((r) => r.code)).toEqual(['ticket_needs_clarification']);
  });

  it('flags a ticket without requirements, even if the provider returns nothing to plan', async () => {
    const empty = makeDraft({ steps: [], acceptanceCriteria: [], platformAreas: { areas: [] } });
    const plan = await planOk(makeTicket(vagueTicketFields()), draftProvider(empty));
    expect(plan.status).toBe('needs_clarification');
    expect(plan.clarification.reasons.map((r) => r.code)).toEqual([
      'ticket_needs_clarification',
      'no_requirements',
      'no_implementation_steps',
      'no_acceptance_criteria',
    ]);
  });

  it('flags a plan without acceptance criteria', async () => {
    const plan = await planOk(makeTicket(), draftProvider(makeDraft({ acceptanceCriteria: [] })));
    expect(plan.status).toBe('needs_clarification');
    expect(plan.clarification.reasons.map((r) => r.code)).toEqual(['no_acceptance_criteria']);
  });

  it('flags a plan without implementation steps', async () => {
    const plan = await planOk(makeTicket(), draftProvider(makeDraft({ steps: [] })));
    expect(plan.clarification.reasons.map((r) => r.code)).toEqual(['no_implementation_steps']);
  });

  it('flags unresolved questions raised by the provider', async () => {
    const draft = makeDraft({ unresolvedQuestions: [{ id: 'Q1', question: 'Which delimiter should be used?' }] });
    const plan = await planOk(makeTicket(), draftProvider(draft));
    expect(plan.status).toBe('needs_clarification');
    expect(plan.unresolvedQuestions).toEqual([{ id: 'Q1', question: 'Which delimiter should be used?' }]);
    expect(plan.clarification.reasons.map((r) => r.code)).toEqual(['unresolved_questions']);
  });
});

describe('planTicket: platform areas', () => {
  it('accepts an unknown classification (no areas) and can still be ready', async () => {
    const plan = await planOk(makeTicket(), draftProvider(makeDraft({ platformAreas: { areas: [] } })));
    expect(plan.platformAreas).toEqual({ areas: [] });
    expect(plan.status).toBe('ready');
  });

  it('keeps several areas with their own confidence for a cross-area ticket', async () => {
    const platformAreas = {
      areas: [
        { area: 'webshop', confidence: 'high', rationale: 'Checkout change.', requirementIds: ['R1'] },
        { area: 'prices_stock', confidence: 'low', rationale: 'May show stock.', requirementIds: [] },
      ],
    };
    const plan = await planOk(makeTicket(), draftProvider(makeDraft({ platformAreas })));
    expect(plan.platformAreas).toEqual(platformAreas);
  });
});

describe('planTicket: provider failures', () => {
  it('reports a provider error result, including whether a retry may help', async () => {
    const provider = fakeProvider(() => ({ ok: false, error: { message: 'rate limited', retryable: true } }));
    const error = await planErr(makeTicket(), provider);
    expect(error).toEqual({ code: 'provider_failed', message: 'Planner provider "fake" failed: rate limited', retryable: true });
    expect(describePlannerError(error)).toMatch(/Retrying later may succeed/);
  });

  it('reports a provider that throws', async () => {
    const provider = fakeProvider(() => {
      throw new Error('boom');
    });
    expect(await planErr(makeTicket(), provider)).toMatchObject({
      code: 'provider_failed',
      message: expect.stringMatching(/threw an error: boom/),
      retryable: false,
    });
  });

  it('reports a provider whose promise rejects', async () => {
    const provider = fakeProvider(() => Promise.reject(new Error('connection reset')));
    expect((await planErr(makeTicket(), provider)).message).toMatch(/connection reset/);
  });

  it('reports a provider error without details', async () => {
    const provider = fakeProvider(() => ({ ok: false }));
    expect(await planErr(makeTicket(), provider)).toMatchObject({
      code: 'provider_failed',
      message: expect.stringMatching(/no error message given/),
      retryable: false,
    });
  });
});

describe('planTicket: invalid provider output', () => {
  it.each([
    ['undefined', undefined],
    ['a string', 'plan'],
    ['an object without ok', { value: makeDraft() }],
  ])('rejects a provider result that is %s', async (_label, raw) => {
    const error = await planErr(makeTicket(), fakeProvider(() => raw));
    expect(error.code).toBe('invalid_plan');
  });

  it.each([
    ['not an object', 'a plan'],
    ['missing fields', { summary: 'x' }],
    ['an unknown field', { ...makeDraft(), status: 'ready' }],
    ['a step citing a requirement the ticket lacks', makeDraft({ steps: [{ id: 'S1', description: 'x', requirementIds: ['R9'], dependsOn: [] }] })],
    ['a criterion not derived from any requirement', makeDraft({ acceptanceCriteria: [{ id: 'AC1', description: 'Fast', requirementIds: [] }] })],
    ['an unknown platform area', makeDraft({ platformAreas: { areas: [{ area: 'mobile_app', confidence: 'low', rationale: 'x', requirementIds: [] }] } })],
    ['a complexity without rationale', makeDraft({ complexity: { level: 'high', rationale: '' } })],
    ['a function value', makeDraft({ summary: () => 'x' })],
  ])('rejects a draft with %s', async (_label, draft) => {
    const error = await planErr(makeTicket(), draftProvider(draft));
    expect(error.code).toBe('invalid_plan');
    expect(error.issues?.length).toBeGreaterThan(0);
    expect(describePlannerError(error)).toMatch(/malformed plan/);
  });

  it('cannot override status or clarification through the draft', async () => {
    const draft = { ...makeDraft(), clarification: { required: false, reasons: [] } };
    const error = await planErr(makeTicket(vagueTicketFields()), draftProvider(draft));
    expect(error.issues).toContainEqual({ path: 'clarification', message: 'is not a known field' });
  });
});

describe('planTicket: timestamps', () => {
  it('uses the injected clock', async () => {
    const plan = await planTicket(makeTicket(), { provider: draftProvider(), clock: fixedClock('2027-03-01T08:00:00.000Z') });
    expect(plan.ok && plan.value.createdAt).toBe('2027-03-01T08:00:00.000Z');
  });

  it('rejects the plan if the clock is invalid', async () => {
    const result = await planTicket(makeTicket(), { provider: draftProvider(), clock: { now: () => new Date('nope') } });
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_plan', issues: [{ path: 'createdAt' }] } });
  });

  it('rejects a plan dated before its ticket', async () => {
    const result = await planTicket(makeTicket(), { provider: draftProvider(), clock: fixedClock('2026-12-05T09:29:59.999Z') });
    expect(result).toMatchObject({
      ok: false,
      error: { issues: [{ path: 'createdAt', message: 'must not be earlier than the ticket was created' }] },
    });
  });
});
