import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createClaudeCodePlanner } from '../../src/adapters/claude-code/provider.js';
import { buildPlanDraftSchema, buildPlanningPrompt, PLANNING_SYSTEM_PROMPT, serializeTicket } from '../../src/adapters/claude-code/prompt.js';
import { buildExecutionRecord } from '../../src/factory/execution/record.js';
import { WORKSPACE_SNAPSHOT_OPTIONS } from '../../src/factory/execution/workspace.js';
import { validateImplementationPlan, validatePlanDraft } from '../../src/factory/planner/plan-validation.js';
import { createRuleBasedPlanner } from '../../src/factory/planner/rule-based-provider.js';
import { planTicket } from '../../src/factory/planner/service.js';
import { createTicketIdGenerator } from '../../src/factory/tickets/id.js';
import { createTicket } from '../../src/factory/tickets/ingest.js';
import { validateExecution } from '../../src/factory/validation/service.js';
import { PLATFORM_AREAS, type ImplementationPlan, type PlanDraft, type Ticket } from '../../src/types/index.js';
import { FACTORY_ROOT, WORKSPACE, factoryConfig } from '../support/execution.js';
import { fixedClock, sequenceRandom } from '../support/fakes.js';
import { draftProvider, makeDraft } from '../support/planner.js';
import { FakeProcessRunner, VERSION_OK, claudeResult, exited } from '../support/process.js';
import { DEMO_1_TICKET, makeTicket } from '../support/tickets.js';
import { ev, fakeTests, makeExecutionResult, tap, validationDeps } from '../support/validation.js';
import { factoryTree } from '../support/workspace.js';

/** The full ticket used in Demo 1 (8 requirements, 6 acceptance criteria). */
const DEMO_1_FULL = [
  'Build a responsive website landing page for a fictional industrial equipment manufacturer named Apex Industrial.',
  '',
  'Requirements:',
  '1. Create a professional homepage with navigation links: Home, Products, About Us and Contact.',
  '2. Add a hero section with a headline, supporting text and View Products button.',
  '3. Display three featured industrial products with names, descriptions and placeholder images.',
  "4. Add an About Us section describing the company's manufacturing capabilities.",
  '5. Add a Contact section with placeholder email, phone and address.',
  '6. Make the website responsive for desktop, tablet and mobile.',
  '7. Use a professional industrial design with accessible colours, readable typography and clear spacing.',
  '8. Ensure navigation links work and there are no broken assets.',
  '',
  'Acceptance criteria:',
  '- AC1: Homepage renders successfully.',
  '- AC2: All four navigation links work.',
  '- AC3: Three featured products are displayed.',
  '- AC4: Layout adapts to mobile and desktop screens.',
  '- AC5: No broken image assets or obvious rendering errors.',
  '- AC6: Semantic HTML and accessible labels are used.',
  '',
].join('\n');

const clock = fixedClock('2026-12-05T10:00:00.000Z');

function ticketFrom(text: string): Ticket {
  const created = createTicket(text, {
    clock: fixedClock('2026-12-05T09:30:00.000Z'),
    generateId: createTicketIdGenerator({ clock, random: sequenceRandom() }),
  });
  if (!created.ok) throw new Error(JSON.stringify(created.error));
  return created.value;
}

async function plan(ticket: Ticket): Promise<ImplementationPlan> {
  const result = await planTicket(ticket, { provider: createRuleBasedPlanner(), clock });
  if (!result.ok) throw new Error(`${result.error.message} ${JSON.stringify(result.error.issues)}`);
  return result.value;
}

describe('rule-based planning of the Demo 1 regression fixture', () => {
  it('plans 3 implementation steps plus a test step from the 3 requirements', async () => {
    const p = await plan(ticketFrom(DEMO_1_TICKET));
    expect(p.status).toBe('ready');
    expect(p.steps.map((s) => [s.id, s.requirementIds])).toEqual([
      ['S1', ['R1']],
      ['S2', ['R2']],
      ['S3', ['R3']],
      ['S4', ['R1', 'R3']],
    ]);
    expect(p.steps[3]?.description).toBe(
      `Add automated tests that check the ticket's acceptance criteria AC1, AC2, AC3; give each test case that verifies a criterion an evidence declaration in its name (for example "[evidence ${p.ticket.id} AC1] ..."); a criterion ID alone is not evidence.`,
    );
  });

  it('keeps exactly the ticket\'s 3 acceptance criteria, with their IDs and text', async () => {
    const p = await plan(ticketFrom(DEMO_1_TICKET));
    expect(p.acceptanceCriteria).toEqual([
      { id: 'AC1', description: 'Homepage renders successfully.', requirementIds: ['R1'] },
      { id: 'AC2', description: 'Navigation links work.', requirementIds: [] },
      { id: 'AC3', description: 'Three featured products are displayed.', requirementIds: ['R3'] },
    ]);
    // No criterion was derived from a requirement, so none is duplicated.
    const descriptions = p.acceptanceCriteria.map((c) => c.description);
    expect(new Set(descriptions).size).toBe(descriptions.length);
    expect(descriptions).not.toContain('Create a professional homepage.');
  });

  it('says where the criteria and their links come from', async () => {
    const p = await plan(ticketFrom(DEMO_1_TICKET));
    const text = p.assumptions.map((a) => a.description).join('\n');
    expect(text).toMatch(/ticket's own, with their original IDs and text; none were derived from requirements/);
    expect(text).toMatch(/shared words \(rule-based\)/);
  });
});

describe('rule-based planning of the full Demo 1 ticket', () => {
  it('has 8 requirements, 6 criteria AC1-AC6 and 9 steps', async () => {
    const ticket = ticketFrom(DEMO_1_FULL);
    expect(ticket.requirements).toHaveLength(8);
    expect(ticket.acceptanceCriteria?.map((c) => c.id)).toEqual(['AC1', 'AC2', 'AC3', 'AC4', 'AC5', 'AC6']);
    const p = await plan(ticket);
    expect(p.status).toBe('ready');
    expect(p.steps).toHaveLength(9);
    expect(p.acceptanceCriteria.map((c) => [c.id, c.description])).toEqual(
      (ticket.acceptanceCriteria ?? []).map((c) => [c.id, c.text]),
    );
    // Links by shared words, e.g. AC2 "navigation links" -> R1 and R8, AC4 "mobile", "desktop" -> R6.
    expect(p.acceptanceCriteria.find((c) => c.id === 'AC2')?.requirementIds).toEqual(['R1', 'R8']);
    expect(p.acceptanceCriteria.find((c) => c.id === 'AC4')?.requirementIds).toEqual(['R6']);
  });
});

describe('rule-based planning: other cases', () => {
  it('still derives one criterion per requirement for tickets without stated criteria', async () => {
    const p = await plan(makeTicket());
    expect(p.acceptanceCriteria).toEqual([
      { id: 'AC1', description: 'Export filtered rows', requirementIds: ['R1'] },
      { id: 'AC2', description: 'Use UTF-8', requirementIds: ['R2'] },
    ]);
  });

  it('does not invent criteria for an empty acceptance criteria section', async () => {
    const ticket = ticketFrom('Shop page for customers\n\nRequirements:\n- Add a cart\n\nAcceptance criteria:\n');
    const p = await plan(ticket);
    expect(p.acceptanceCriteria).toEqual([]);
    expect(p.status).toBe('needs_clarification');
    expect(p.clarification.reasons.map((r) => r.code)).toEqual(
      expect.arrayContaining(['ticket_needs_clarification', 'no_acceptance_criteria', 'unresolved_questions']),
    );
    expect(p.unresolvedQuestions.map((q) => q.question)).toContain(
      'What are the acceptance criteria? The ticket has an acceptance criteria section, but it is empty.',
    );
  });

  it('asks about duplicate criterion IDs and keeps the plan unique', async () => {
    const ticket = ticketFrom('Shop page for customers\n\nRequirements:\n- Add a cart\n\nAcceptance criteria:\n- AC1: Cart shows items\n- AC1: Totals are correct');
    const p = await plan(ticket);
    expect(p.acceptanceCriteria.map((c) => c.id)).toEqual(['AC1', 'AC2']);
    expect(p.status).toBe('needs_clarification');
    expect(p.unresolvedQuestions).toEqual([
      { id: 'Q1', question: expect.stringMatching(/Which IDs should the acceptance criteria have/) as unknown, lines: [7, 8] },
    ]);
  });

  it('keeps non-sequential ticket IDs', async () => {
    const ticket = ticketFrom('Shop page for customers\n\nRequirements:\n- Add a cart\n\nAcceptance criteria:\n- AC3: Cart shows items\n- AC7: Totals are correct');
    const p = await plan(ticket);
    expect(p.acceptanceCriteria.map((c) => c.id)).toEqual(['AC3', 'AC7']);
    expect(p.steps.at(-1)?.description).toMatch(/criteria AC3, AC7;/);
  });
});

describe('plan validation with ticket-stated criteria', () => {
  const ticket = ticketFrom(DEMO_1_TICKET);
  const criteria = [
    { id: 'AC1', description: 'Homepage renders successfully.', requirementIds: ['R1'] },
    { id: 'AC2', description: 'Navigation links work.', requirementIds: [] },
    { id: 'AC3', description: 'Three featured products are displayed.', requirementIds: ['R3'] },
  ];
  const draft = (acceptanceCriteria: unknown): PlanDraft =>
    makeDraft({
      steps: [{ id: 'S1', description: 'Build the page', requirementIds: ['R1', 'R2', 'R3'], dependsOn: [] }],
      acceptanceCriteria,
    });
  const issues = (acceptanceCriteria: unknown) => {
    const result = validatePlanDraft(draft(acceptanceCriteria), ticket);
    return result.ok ? [] : result.error.map((i) => `${i.path}: ${i.message}`);
  };

  it('accepts the ticket\'s criteria, including one that cites no requirement', () => {
    expect(issues(criteria)).toEqual([]);
  });

  it('rejects an added criterion (for example one derived from a requirement)', () => {
    expect(issues([...criteria, { id: 'AC4', description: 'Create a professional homepage.', requirementIds: ['R1'] }])).toEqual([
      'acceptanceCriteria[3].id: "AC4" is not an acceptance criterion of the ticket; use the ticket\'s criteria only',
    ]);
  });

  it('rejects a missing criterion', () => {
    expect(issues(criteria.slice(0, 2))).toEqual(["acceptanceCriteria: must include the ticket's acceptance criterion AC3"]);
  });

  it('rejects reworded or renumbered criteria', () => {
    expect(issues([{ ...criteria[0], description: 'The homepage renders.' }, criteria[1], criteria[2]])).toEqual([
      "acceptanceCriteria[0].description: must be the ticket's own text for AC1",
    ]);
    expect(issues([{ ...criteria[0], id: 'AC9' }, criteria[1], criteria[2]])).toEqual([
      'acceptanceCriteria[0].id: "AC9" is not an acceptance criterion of the ticket; use the ticket\'s criteria only',
      "acceptanceCriteria: must include the ticket's acceptance criterion AC1",
    ]);
  });

  it('rejects duplicated criteria', () => {
    expect(issues([...criteria, criteria[0]])).toEqual(['acceptanceCriteria[3].id: duplicate id "AC1"']);
  });

  it('still requires a cited requirement for derived criteria on tickets without stated criteria', () => {
    const legacy = makeTicket();
    const result = validatePlanDraft(makeDraft({ acceptanceCriteria: [{ id: 'AC1', description: 'x', requirementIds: [] }] }), legacy);
    expect(result.ok).toBe(false);
  });

  it('applies the same rules to a stored plan read back with its ticket', async () => {
    const p = await plan(ticket);
    expect(validateImplementationPlan(p, { ticket }).ok).toBe(true);
    const tampered = { ...p, acceptanceCriteria: [...p.acceptanceCriteria, { id: 'AC4', description: 'Extra', requirementIds: ['R1'] }] };
    expect(validateImplementationPlan(tampered, { ticket }).ok).toBe(false);
  });

  it('rejects a provider that renumbers criteria through the planner service', async () => {
    const result = await planTicket(ticket, { provider: draftProvider(draft(criteria.map((c, i) => ({ ...c, id: `AC${i + 4}` })))), clock });
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_plan' } });
  });
});

describe('Claude Code planner prompt with ticket-stated criteria', () => {
  const ticket = ticketFrom(DEMO_1_TICKET);

  it('sends requirements and acceptance criteria separately', () => {
    const parsed = JSON.parse(serializeTicket(ticket)) as Record<string, unknown>;
    expect(parsed.requirements).toEqual(ticket.requirements);
    expect(parsed.acceptanceCriteria).toEqual(ticket.acceptanceCriteria);
    expect(buildPlanningPrompt(ticket, PLATFORM_AREAS)).toMatch(/"acceptanceCriteria" \(how the work is checked/);
    expect(serializeTicket(makeTicket())).not.toContain('acceptanceCriteria');
  });

  it('tells the model to keep the ticket\'s criteria unchanged and not to derive them from requirements', () => {
    expect(PLANNING_SYSTEM_PROMPT).toMatch(/the plan's acceptance criteria are exactly that list/);
    expect(PLANNING_SYSTEM_PROMPT).toMatch(/do not turn requirements into criteria/);
  });

  it('limits the schema to the ticket\'s criterion IDs and count, without their text', () => {
    const schema = buildPlanDraftSchema(ticket, PLATFORM_AREAS) as { properties: { acceptanceCriteria: Record<string, unknown> } };
    const ac = schema.properties.acceptanceCriteria as {
      minItems: number;
      maxItems: number;
      items: { properties: { id: { enum: string[] }; description: Record<string, unknown> } };
    };
    expect(ac.minItems).toBe(3);
    expect(ac.maxItems).toBe(3);
    expect(ac.items.properties.id.enum).toEqual(['AC1', 'AC2', 'AC3']);
    // The schema is a command-line argument: criterion text is sent on stdin only.
    expect(ac.items.properties.description).toEqual({ type: 'string' });
    const json = JSON.stringify(schema);
    for (const c of ticket.acceptanceCriteria ?? []) expect(json).not.toContain(c.text);
  });

  it('allows no criteria in the schema for an empty criteria section', () => {
    const empty = ticketFrom('Shop page for customers\n\nRequirements:\n- Add a cart\n\nAcceptance criteria:\n');
    const schema = buildPlanDraftSchema(empty, PLATFORM_AREAS) as { properties: { acceptanceCriteria: Record<string, unknown> } };
    expect(schema.properties.acceptanceCriteria).toMatchObject({ type: 'array', maxItems: 0 });
  });

  it('keeps the free schema for tickets without stated criteria', () => {
    const schema = buildPlanDraftSchema(makeTicket(), PLATFORM_AREAS) as { properties: { acceptanceCriteria: Record<string, unknown> } };
    expect(schema.properties.acceptanceCriteria).not.toHaveProperty('minItems');
  });
});

describe('end to end: ticket criterion IDs reach independent validation', () => {
  it('validates the ticket\'s AC1-AC3 by tests that declare them for this ticket', async () => {
    const ticket = ticketFrom(DEMO_1_TICKET);
    const p = await plan(ticket);
    const tree = factoryTree(FACTORY_ROOT);
    const files: Record<string, string> = {
      'src/home.js': 'export const home = () => "Apex";\n',
      'tests/home.test.js':
        "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { home } from '../src/home.js';\n" +
        `test('${ev('AC1', 'Homepage renders successfully', ticket.id)}', () => { assert.equal(home(), 'Apex'); });\n`,
    };
    for (const [rel, content] of Object.entries(files)) tree.write(path.join(WORKSPACE, rel), content);
    const execution = makeExecutionResult({ created: Object.keys(files).sort(), modified: [], deleted: [] }, p, { ticketId: ticket.id });
    const snapshot = tree.inspector().snapshot(WORKSPACE, WORKSPACE_SNAPSHOT_OPTIONS);
    if (!snapshot.ok) throw new Error('snapshot failed');
    const record = buildExecutionRecord(execution, p, snapshot.value);
    const tests = fakeTests(() =>
      exited(tap([
        [ev('AC1', 'Homepage renders successfully', ticket.id), true],
        [ev('AC2', 'Navigation links work', ticket.id), true],
        [ev('AC3', 'Three featured products are displayed', ticket.id), false],
      ])),
    );
    const result = await validateExecution({ ticket, execution, record }, factoryConfig(), validationDeps(tree, { tests }), { runTests: true, testTimeoutMs: 60_000 });
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.acceptanceCriteria.map((c) => [c.id, c.status])).toEqual([
      ['AC1', 'passed'],
      ['AC2', 'passed'],
      ['AC3', 'failed'],
    ]);
    expect(result.value.status).toBe('failed');
  });
});

describe('Claude Code planner process: ticket text only on stdin', () => {
  const MARKERS = ['QZX-DESCRIPTION-7781', 'QZX-REQUIREMENT-4410', 'QZX-CRITERION-9923', 'QZX-TITLE-1205'];
  const ticket = ticketFrom(
    [
      `Marker title ${MARKERS[3] ?? ''}`,
      '',
      `Background prose ${MARKERS[0] ?? ''}.`,
      '',
      'Requirements:',
      `1. Build the widget ${MARKERS[1] ?? ''}`,
      '',
      'Acceptance criteria:',
      `- AC1: Widget renders ${MARKERS[2] ?? ''}`,
      '- AC2: Widget closes',
    ].join('\n'),
  );
  const draft = makeDraft({
    platformAreas: { areas: [] },
    steps: [{ id: 'S1', description: 'Build it', requirementIds: ['R1'], dependsOn: [] }],
    acceptanceCriteria: (ticket.acceptanceCriteria ?? []).map((c) => ({ id: c.id, description: c.text, requirementIds: [] })),
  });

  async function run(response: unknown) {
    const runner = new FakeProcessRunner((_req, i) => (i === 0 ? VERSION_OK : exited(claudeResult(response))));
    const provider = createClaudeCodePlanner({ settings: { executable: 'claude', timeoutMs: 60_000 }, runner, cwd: '/virtual/tmp', env: {} });
    const result = await planTicket(ticket, { provider, clock });
    return { runner, result };
  }

  it('never puts ticket text in process arguments, and sends all of it on stdin', async () => {
    const { runner, result } = await run(draft);
    expect(result.ok && result.value.status).toBe('ready');
    const call = runner.calls[1];
    expect(call).toBeDefined();
    const args = (call?.args ?? []).join('\n');
    const texts = [
      ticket.title,
      ticket.description,
      // Every content line (headings such as "Requirements:" are fixed words the system prompt also uses).
      ...ticket.description.split('\n').filter((l) => l.trim() !== '' && !l.trim().endsWith(':')),
      ...ticket.requirements.map((r) => r.text),
      ...(ticket.acceptanceCriteria ?? []).map((c) => c.text),
      ...MARKERS,
    ];
    for (const text of texts) expect(args, text).not.toContain(text);
    for (const marker of MARKERS) expect(call?.stdin).toContain(marker);
    // The version check carries nothing from the ticket either.
    expect(runner.calls[0]?.args).toEqual(['--version']);
  });

  it('still rejects a reworded criterion from Claude (validation not weakened)', async () => {
    const reworded = { ...draft, acceptanceCriteria: draft.acceptanceCriteria.map((c, i) => (i === 0 ? { ...c, description: 'Widget appears' } : c)) };
    const { result } = await run(reworded);
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_plan', issues: [{ path: 'acceptanceCriteria[0].description' }] } });
  });

  it.each([
    ['missing', (cs: PlanDraft['acceptanceCriteria']) => cs.slice(0, 1)],
    ['extra', (cs: PlanDraft['acceptanceCriteria']) => [...cs, { id: 'AC3', description: 'Extra', requirementIds: ['R1'] }]],
    ['duplicated', (cs: PlanDraft['acceptanceCriteria']) => [...cs, ...cs.slice(0, 1)]],
  ])('still rejects %s criteria from Claude', async (_label, change) => {
    const { result } = await run({ ...draft, acceptanceCriteria: change(draft.acceptanceCriteria) });
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_plan' } });
  });
});

describe('empty acceptance criteria section: both planners fail safely', () => {
  const ticket = ticketFrom('Shop page for customers\n\nRequirements:\n- Add a cart\n\nAcceptance criteria:\n');
  const draft = makeDraft({
    platformAreas: { areas: [] },
    steps: [{ id: 'S1', description: 'Add the cart', requirementIds: ['R1'], dependsOn: [] }],
    acceptanceCriteria: [],
  });

  function claude(response: unknown) {
    const runner = new FakeProcessRunner((_req, i) => (i === 0 ? VERSION_OK : exited(claudeResult(response))));
    return createClaudeCodePlanner({ settings: { executable: 'claude', timeoutMs: 60_000 }, runner, cwd: '/virtual/tmp', env: {} });
  }

  it('rule-based: needs_clarification with no invented criteria', async () => {
    const result = await planTicket(ticket, { provider: createRuleBasedPlanner(), clock });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.status).toBe('needs_clarification');
    expect(result.value.acceptanceCriteria).toEqual([]);
    expect(result.value.clarification.reasons.map((r) => r.code)).toContain('no_acceptance_criteria');
  });

  it('Claude: a draft with no criteria (as the schema requires) gives needs_clarification, not invalid_plan', async () => {
    const result = await planTicket(ticket, { provider: claude(draft), clock });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.status).toBe('needs_clarification');
    expect(result.value.clarification.reasons.map((r) => r.code)).toEqual(
      expect.arrayContaining(['ticket_needs_clarification', 'no_acceptance_criteria']),
    );
  });

  it('Claude: criteria invented despite the schema are still rejected', async () => {
    const invented = { ...draft, acceptanceCriteria: [{ id: 'AC1', description: 'Cart works', requirementIds: ['R1'] }] };
    const result = await planTicket(ticket, { provider: claude(invented), clock });
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_plan' } });
  });
});
