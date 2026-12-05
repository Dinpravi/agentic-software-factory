import { describe, expect, it } from 'vitest';
import { MAX_PLAN_ITEMS, validatePlanDraft } from '../../src/factory/planner/plan-validation.js';
import { RULE_BASED_PROVIDER_NAME, createRuleBasedPlanner } from '../../src/factory/planner/rule-based-provider.js';
import { planTicket } from '../../src/factory/planner/service.js';
import { createTicketIdGenerator } from '../../src/factory/tickets/id.js';
import { createTicket } from '../../src/factory/tickets/ingest.js';
import { PLATFORM_AREAS, type ImplementationPlan, type PlanDraft, type Ticket } from '../../src/types/index.js';
import { fixedClock, sequenceRandom } from '../support/fakes.js';
import { vagueTicketFields } from '../support/planner.js';
import { makeTicket } from '../support/tickets.js';

const clock = fixedClock('2026-12-05T10:00:00.000Z');
const provider = createRuleBasedPlanner();

async function draftFor(ticket: Ticket): Promise<PlanDraft> {
  const result = await provider.plan({ ticket, platformAreas: PLATFORM_AREAS });
  if (!result.ok) throw new Error(result.error.message);
  // Whatever the provider returns must pass the same validation the service applies.
  expect(validatePlanDraft(result.value, ticket)).toEqual({ ok: true, value: result.value });
  return result.value;
}

async function planFor(ticket: Ticket): Promise<ImplementationPlan> {
  const result = await planTicket(ticket, { provider, clock });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

function ticketFromText(text: string): Ticket {
  const created = createTicket(text, {
    clock: fixedClock('2026-12-05T09:30:00.000Z'),
    generateId: createTicketIdGenerator({ clock, random: sequenceRandom() }),
  });
  if (!created.ok) throw new Error('ticket creation failed');
  return created.value;
}

function req(id: string, text: string, extra: Record<string, unknown> = {}) {
  return { id, text, line: Number(id.slice(1)) + 2, source: 'list', ...extra };
}

describe('rule-based provider', () => {
  it('identifies itself as rule-based, not as a model', () => {
    expect(provider.name).toBe(RULE_BASED_PROVIDER_NAME);
    expect(provider.method).toBe('rule_based');
  });

  it('plans a clear ticket as ready, with one step per requirement and a test step', async () => {
    const ticket = makeTicket();
    const plan = await planFor(ticket);
    expect(plan.status).toBe('ready');
    expect(plan.generatedBy).toEqual({ provider: 'rule-based', method: 'rule_based' });
    expect(plan.summary).toBe('Add CSV export');
    expect(plan.steps).toEqual([
      { id: 'S1', description: 'Implement R1: "Export filtered rows"', requirementIds: ['R1'], dependsOn: [] },
      { id: 'S2', description: 'Implement R2: "Use UTF-8"', requirementIds: ['R2'], dependsOn: [] },
      { id: 'S3', description: `Add automated tests that check acceptance criteria AC1–AC2; give each test case that verifies a criterion an evidence declaration in its name (for example "[evidence ${ticket.id} AC1] ..."); a criterion ID alone is not evidence.`, requirementIds: ['R1', 'R2'], dependsOn: ['S1', 'S2'] },
    ]);
    expect(plan.acceptanceCriteria).toEqual([
      { id: 'AC1', description: 'Export filtered rows', requirementIds: ['R1'] },
      { id: 'AC2', description: 'Use UTF-8', requirementIds: ['R2'] },
    ]);
    expect(plan.complexity.level).toBe('low');
    expect(plan.unresolvedQuestions).toEqual([]);
  });

  it('is deterministic', async () => {
    const ticket = makeTicket();
    expect(await draftFor(ticket)).toEqual(await draftFor(ticket));
  });

  it('does not invent requirements: criteria are the ticket requirement texts', async () => {
    const ticket = makeTicket({
      requirements: [
        req('R1', 'Create a report containing:'),
        req('R2', 'Total revenue', { parentId: 'R1' }),
        req('R3', 'Top customers', { parentId: 'R1' }),
        req('R4', 'Reports must load in under 2 seconds.', { source: 'sentence' }),
      ],
    });
    const draft = await draftFor(ticket);
    const texts = ticket.requirements.map((r) => r.text);
    for (const c of draft.acceptanceCriteria) {
      const cited = c.requirementIds.map((id) => ticket.requirements.find((r) => r.id === id)?.text);
      expect(c.description).toBe(cited.join(' '));
      for (const t of cited) expect(texts).toContain(t);
    }
    expect(draft.acceptanceCriteria.map((c) => c.description)).toEqual([
      'Create a report containing: Total revenue',
      'Create a report containing: Top customers',
      'Reports must load in under 2 seconds.',
    ]);
    // Nested items are covered by their parent's step.
    expect(draft.steps[0]).toMatchObject({ requirementIds: ['R1', 'R2', 'R3'], description: expect.stringContaining('(including R2, R3)') });
    expect(draft.risks.map((r) => r.requirementIds)).toContainEqual(['R4']);
  });

  it('shortens long requirement quotes in steps but keeps criteria complete', async () => {
    const long = `Must ${'support many formats '.repeat(20)}`.trim();
    const draft = await draftFor(makeTicket({ requirements: [req('R1', long)] }));
    expect(draft.steps[0]?.description.length).toBeLessThan(230);
    expect(draft.steps[0]?.description).toMatch(/…"$/);
    expect(draft.acceptanceCriteria[0]?.description).toBe(long);
  });

  describe('platform areas', () => {
    it('leaves the area unknown when nothing points to one, and says so', async () => {
      const draft = await draftFor(makeTicket());
      expect(draft.platformAreas).toEqual({ areas: [] });
      expect(draft.assumptions.map((a) => a.description)).toContain(
        'No platform area could be identified from the ticket; the plan does not assume one.',
      );
    });

    it('suggests several areas for a cross-area ticket, with evidence and a coordination risk', async () => {
      const ticket = makeTicket({
        title: 'Faster checkout for logged-in customers',
        requirements: [
          req('R1', 'Customers must stay signed in with SSO during checkout.'),
          req('R2', 'Show stock availability in the cart.'),
        ],
      });
      const { platformAreas, risks, assumptions } = await draftFor(ticket);
      expect(platformAreas.areas.map((a) => [a.area, a.confidence, a.requirementIds])).toEqual([
        ['customer_login', 'low', ['R1']],
        ['prices_stock', 'medium', ['R2']],
        ['webshop', 'medium', ['R1', 'R2']],
      ]);
      expect(platformAreas.primary).toBeUndefined(); // tie: no clear primary
      expect(platformAreas.areas[0]?.rationale).toMatch(/^Keyword match, not semantic analysis: "sso" in R1 \(text or section heading\)\.$/);
      expect(risks.map((r) => r.description)).toContainEqual(expect.stringContaining('3 platform areas (Customer Login, Prices & Stock, Webshop)'));
      expect(assumptions.map((a) => a.description)).toContain('Platform areas were suggested by keyword matching and may be incomplete or wrong.');
    });

    it('chooses a primary area only when one clearly leads', async () => {
      const ticket = makeTicket({ requirements: [req('R1', 'Add a PDF datasheet download'), req('R2', 'Track page views')] });
      const { platformAreas } = await draftFor(ticket);
      expect(platformAreas.primary).toBe('documents');
      expect(platformAreas.areas.map((a) => a.area)).toEqual(['website_pages', 'documents']);
    });

    it("trusts the ticket's own classification with high confidence", async () => {
      const ticket = makeTicket({ classification: { category: 'Webshop', labels: ['operations-security', 'unrelated'] } });
      const { platformAreas } = await draftFor(ticket);
      expect(platformAreas.areas).toEqual([
        { area: 'webshop', confidence: 'high', rationale: `The ticket's own classification names "Webshop".`, requirementIds: [] },
        { area: 'operations_security', confidence: 'high', rationale: `The ticket's own classification names "operations-security".`, requirementIds: [] },
      ]);
      expect(platformAreas.primary).toBeUndefined();
    });

    it('only uses the areas it is offered', async () => {
      const ticket = makeTicket({ requirements: [req('R1', 'Show stock in the cart')] });
      const result = await provider.plan({ ticket, platformAreas: PLATFORM_AREAS.filter((a) => a.id === 'webshop') });
      expect(result.ok && result.value.platformAreas.areas.map((a) => a.area)).toEqual(['webshop']);
    });

    it('matches whole words only', async () => {
      const ticket = makeTicket({ title: 'Maintain the paging logic', requirements: [req('R1', 'Explain the cartesian product')] });
      expect((await draftFor(ticket)).platformAreas.areas).toEqual([]);
    });
  });

  describe('dependencies', () => {
    it('lists dependencies the ticket states, citing the requirement', async () => {
      const ticket = makeTicket({
        requirements: [req('R1', 'Integrate with the existing ERP price feed'), req('R2', 'Show prices'), req('R3', 'Blocked by the API migration')],
      });
      const { dependencies, assumptions } = await draftFor(ticket);
      expect(dependencies).toEqual([
        { id: 'D1', description: 'R1 states a dependency: "Integrate with the existing ERP price feed"', requirementIds: ['R1'] },
        { id: 'D2', description: 'R3 states a dependency: "Blocked by the API migration"', requirementIds: ['R3'] },
      ]);
      expect(assumptions.map((a) => a.description).join('\n')).not.toMatch(/states no dependencies/);
    });

    it('records an explicit assumption when no dependencies are stated', async () => {
      const { dependencies, assumptions } = await draftFor(makeTicket());
      expect(dependencies).toEqual([]);
      expect(assumptions.map((a) => a.description)).toContain(
        'The ticket states no dependencies, so none are listed; unstated dependencies may still exist.',
      );
    });
  });

  describe('assumptions', () => {
    it('always states that requirements are taken as written and that rules, not analysis, made the plan', async () => {
      const { assumptions } = await draftFor(makeTicket());
      expect(assumptions.slice(0, 2)).toEqual([
        { id: 'A1', description: 'Requirements are taken exactly as written in the ticket; this plan adds no business requirements.' },
        { id: 'A2', description: 'Steps and estimates come from fixed rules (rule-based provider), not from an analysis of the problem.' },
      ]);
      expect(assumptions.map((a) => a.id)).toEqual(assumptions.map((_, i) => `A${i + 1}`));
    });
  });

  describe('complexity', () => {
    it.each<[string, number, string]>([
      ['low', 3, 'Must do thing'],
      ['medium', 4, 'Must do thing'],
      ['medium', 10, 'Must do thing'],
      ['high', 11, 'Must do thing'],
      ['high', 2, 'Must use SSO, checkout cart, stock price'],
    ])('estimates %s for %i requirements like "%s"', async (level, count, text) => {
      const ticket = makeTicket({ requirements: Array.from({ length: count }, (_, i) => req(`R${i + 1}`, text)) });
      const { complexity } = await draftFor(ticket);
      expect(complexity.level).toBe(level);
      expect(complexity.rationale).toMatch(/^Rule-based estimate from counts only: .* It does not assess technical difficulty\.$/);
    });

    it('is unknown when there are no requirements', async () => {
      const { complexity } = await draftFor(makeTicket(vagueTicketFields()));
      expect(complexity).toEqual({ level: 'unknown', rationale: expect.stringMatching(/No requirements were identified/) });
    });
  });

  describe('incomplete and ambiguous tickets', () => {
    it('copies open questions from the ticket and is not ready', async () => {
      const ticket = ticketFromText(
        'Password reset\n\nUsers must be able to reset their password by email.\n\nWhich email provider do we use? TBD\nTODO: rate limits',
      );
      const plan = await planFor(ticket);
      expect(plan.status).toBe('needs_clarification');
      expect(plan.unresolvedQuestions).toEqual([
        { id: 'Q1', question: 'Which email provider do we use? TBD', lines: [5] },
        { id: 'Q2', question: 'TODO: rate limits', lines: [6] },
      ]);
      expect(plan.clarification.reasons.map((r) => r.code)).toEqual(['ticket_needs_clarification', 'unresolved_questions']);
      expect(plan.risks[0]?.description).toMatch(/flagged for clarification/);
      expect(plan.complexity.rationale).toMatch(/estimate may change/);
    });

    it('plans a vague ticket with no requirements as needing clarification, with nothing invented', async () => {
      const plan = await planFor(ticketFromText('Make it better'));
      expect(plan).toMatchObject({
        status: 'needs_clarification',
        steps: [],
        acceptanceCriteria: [],
        dependencies: [],
        complexity: { level: 'unknown' },
        platformAreas: { areas: [] },
      });
      expect(plan.unresolvedQuestions.map((q) => q.question)).toEqual([
        'What should be built? No individual requirements were identified in the ticket.',
        'Can the ticket be described in more detail? It is too short to plan from.',
      ]);
      expect(plan.clarification.reasons.map((r) => r.code)).toEqual([
        'ticket_needs_clarification',
        'no_requirements',
        'no_implementation_steps',
        'no_acceptance_criteria',
        'unresolved_questions',
      ]);
    });

    it('asks for a goal when the ticket has no title', async () => {
      const ticket = ticketFromText('- Users must be able to export rows\n- Exports should use UTF-8');
      const plan = await planFor(ticket);
      expect(plan.unresolvedQuestions[0]?.question).toBe('What is the goal of this ticket? It has no clear title.');
      expect(plan.status).toBe('needs_clarification');
    });
  });

  it('plans a realistic multi-section ticket parsed from text', async () => {
    const ticket = ticketFromText(
      [
        'Customer price lists',
        '',
        '1. Customer Login',
        '',
        '* Logged-in customers must see their own price list.',
        '',
        '2. Prices & Stock',
        '',
        'Prices must come from the existing ERP integration.',
        '* Show stock availability next to each price',
      ].join('\n'),
    );
    const plan = await planFor(ticket);
    expect(plan.status).toBe('ready');
    expect(plan.steps.map((s) => s.requirementIds)).toEqual([['R1'], ['R2'], ['R3'], ['R1', 'R2', 'R3']]);
    expect(plan.dependencies.map((d) => d.requirementIds)).toEqual([['R2']]);
    expect(plan.platformAreas.areas.map((a) => a.area)).toEqual(expect.arrayContaining(['customer_login', 'prices_stock']));
    expect(plan.ticket).toEqual({ id: ticket.id, title: 'Customer price lists', status: 'new', createdAt: ticket.createdAt });
  });

  it('returns a provider error for tickets beyond its size limit', async () => {
    const requirements = Array.from({ length: MAX_PLAN_ITEMS }, (_, i) => req(`R${i + 1}`, 'x'));
    const result = await provider.plan({ ticket: makeTicket({ requirements }), platformAreas: PLATFORM_AREAS });
    expect(result).toEqual({ ok: false, error: { message: expect.stringMatching(/1000 requirements/), retryable: false } });
  });

  it('handles the largest supported ticket quickly', async () => {
    const requirements = Array.from({ length: MAX_PLAN_ITEMS - 1 }, (_, i) =>
      req(`R${i + 1}`, `Requirement ${i} must handle checkout, stock and login ${'x'.repeat(80)}`),
    );
    const started = performance.now();
    const plan = await planFor(makeTicket({ requirements }));
    expect(performance.now() - started).toBeLessThan(2000);
    expect(plan.steps).toHaveLength(MAX_PLAN_ITEMS);
  });
});
