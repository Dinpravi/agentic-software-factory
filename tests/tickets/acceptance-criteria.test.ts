import { describe, expect, it } from 'vitest';
import {
  finalizeCriteria,
  isAcceptanceHeading,
  looksLikeCriterionLabel,
  splitCriterionLabel,
  criterionDraft,
} from '../../src/factory/tickets/acceptance.js';
import { createTicketIdGenerator } from '../../src/factory/tickets/id.js';
import { createTicket } from '../../src/factory/tickets/ingest.js';
import { parseTicketText } from '../../src/factory/tickets/parser.js';
import { validateTicket } from '../../src/factory/tickets/validation.js';
import type { Ticket } from '../../src/types/index.js';
import { fixedClock, sequenceRandom } from '../support/fakes.js';
import { DEMO_1_TICKET, makeTicket } from '../support/tickets.js';

const reqTexts = (t: string) => parseTicketText(t).requirements.map((r) => r.text);
const criteria = (t: string) => parseTicketText(t).acceptanceCriteria?.map((c) => [c.id, c.idSource, c.text]);
const codes = (t: string) => parseTicketText(t).clarification.reasons.map((r) => r.code);

function ticketFrom(text: string): Ticket {
  const clock = fixedClock('2026-12-05T09:30:00.000Z');
  const created = createTicket(text, { clock, generateId: createTicketIdGenerator({ clock, random: sequenceRandom() }) });
  if (!created.ok) throw new Error(JSON.stringify(created.error));
  return created.value;
}

describe('Demo 1 regression: separate Requirements and Acceptance criteria sections', () => {
  const parsed = parseTicketText(DEMO_1_TICKET);

  it('finds 3 requirements and 3 acceptance criteria, not 6 requirements', () => {
    expect(parsed.requirements).toHaveLength(3);
    expect(parsed.acceptanceCriteria).toHaveLength(3);
  });

  it('keeps the requirements exactly as written', () => {
    expect(parsed.requirements).toEqual([
      { id: 'R1', text: 'Create a professional homepage.', line: 5, source: 'list', section: 'Requirements' },
      { id: 'R2', text: 'Add a hero section.', line: 6, source: 'list', section: 'Requirements' },
      { id: 'R3', text: 'Display three featured products.', line: 7, source: 'list', section: 'Requirements' },
    ]);
  });

  it('preserves the original criterion IDs AC1, AC2 and AC3 and their text', () => {
    expect(parsed.acceptanceCriteria).toEqual([
      { id: 'AC1', idSource: 'ticket', text: 'Homepage renders successfully.', line: 11, source: 'list' },
      { id: 'AC2', idSource: 'ticket', text: 'Navigation links work.', line: 12, source: 'list' },
      { id: 'AC3', idSource: 'ticket', text: 'Three featured products are displayed.', line: 13, source: 'list' },
    ]);
  });

  it('needs no clarification, and the stored ticket keeps the original description', () => {
    expect(parsed.clarification).toEqual({ required: false, reasons: [] });
    const ticket = ticketFrom(DEMO_1_TICKET);
    expect(ticket.description).toBe(DEMO_1_TICKET);
    expect(ticket.status).toBe('new');
    expect(ticket.acceptanceCriteria?.map((c) => c.id)).toEqual(['AC1', 'AC2', 'AC3']);
    expect(validateTicket(JSON.parse(JSON.stringify(ticket))).ok).toBe(true);
  });

  it('never puts criterion text into requirements', () => {
    expect(reqTexts(DEMO_1_TICKET).some((t) => /AC\d|renders successfully/.test(t))).toBe(false);
  });
});

describe('acceptance criteria: list formats and headings', () => {
  it.each([
    ['numbered criteria', 'Shop\n\nRequirements:\n- Add a cart\n\nAcceptance criteria:\n1. AC1: Cart shows items\n2. AC2: Totals are correct'],
    ['bullets with "-"', 'Shop\n\nRequirements:\n1. Add a cart\n\nAcceptance criteria:\n- AC1: Cart shows items\n- AC2: Totals are correct'],
    ['bullets with "•" and "+"', 'Shop\n\nRequirements:\n+ Add a cart\n\nAcceptance criteria:\n• AC1: Cart shows items\n• AC2: Totals are correct'],
    ['a markdown heading', 'Shop\n\n## Requirements\n- Add a cart\n\n## Acceptance Criteria\n- AC1: Cart shows items\n- AC2: Totals are correct'],
    ['a plain heading', 'Shop\n\nRequirements\n\n- Add a cart\n\nAcceptance Criteria\n\n- AC1: Cart shows items\n- AC2: Totals are correct'],
    ['a bold heading without blank lines', 'Shop\n\n**Requirements:**\n- Add a cart\n**Acceptance criteria:**\n- AC1: Cart shows items\n- AC2: Totals are correct'],
    ['numbered section headings', 'Shop\n\n1. Requirements\n   - Add a cart\n2. Acceptance criteria\n   - AC1: Cart shows items\n   - AC2: Totals are correct'],
    ['"Definition of done"', 'Shop\n\nRequirements:\n- Add a cart\n\nDefinition of done:\n- AC1: Cart shows items\n- AC2: Totals are correct'],
    ['"Acceptance criteria (ACs)"', 'Shop\n\nRequirements:\n- Add a cart\n\nAcceptance criteria (ACs):\n- AC1: Cart shows items\n- AC2: Totals are correct'],
    ['a long acceptance heading', 'Shop\n\nRequirements:\n- Add a cart\n\nAcceptance criteria for the cart page:\n- AC1: Cart shows items\n- AC2: Totals are correct'],
  ])('separates requirements from criteria with %s', (_label, text) => {
    expect(reqTexts(text)).toEqual(['Add a cart']);
    expect(criteria(text)).toEqual([
      ['AC1', 'ticket', 'Cart shows items'],
      ['AC2', 'ticket', 'Totals are correct'],
    ]);
  });

  it.each([
    ['AC1: text', 1, 'text'],
    ['AC1 - text', 1, 'text'],
    ['AC1 – text', 1, 'text'],
    ['AC-2. text', 2, 'text'],
    ['AC 3) text', 3, 'text'],
    ['ac4: text', 4, 'text'],
    ['[AC5] text', 5, 'text'],
    ['**AC6:** text', 6, 'text'],
    ['**AC7**: text', 7, 'text'],
    ['AC08: text', 8, 'text'],
    ['AC9:', 9, ''],
  ])('reads the label %j', (text, number, rest) => {
    expect(splitCriterionLabel(text)).toEqual({ number, rest });
  });

  it.each(['AC 230V supply', 'AC power must be stable', 'ACME: widgets', 'AC1 text', 'AC0: text', 'ACx: text', 'AC: text', 'Accept the terms'])(
    'does not read %j as a label',
    (text) => expect(splitCriterionLabel(text)).toBeNull(),
  );

  it('recognises malformed labels only when they look like one', () => {
    expect(['AC: x', 'ACx: x', 'AC0: x', 'AC1 x', 'AC#1: x'].every(looksLikeCriterionLabel)).toBe(true);
    expect(['AC power', 'Accept', 'Homepage renders'].some(looksLikeCriterionLabel)).toBe(false);
  });

  it.each(['Acceptance criteria', 'Acceptance Criteria:', 'acceptance criterion', 'Acceptance tests', 'ACs', '**Acceptance criteria:**', 'Definition of Done', 'Done when', 'Success criteria'])(
    'treats %j as an acceptance heading',
    (heading) => expect(isAcceptanceHeading(heading)).toBe(true),
  );

  it.each(['Requirements', 'Acceptance', 'Accessibility', 'Notes', 'Scope'])('does not treat %j as an acceptance heading', (heading) => {
    expect(isAcceptanceHeading(heading)).toBe(false);
  });

  it('numbers unlabelled criteria in order', () => {
    expect(criteria('Shop\n\nRequirements:\n- Add a cart\n\nAcceptance criteria:\n- Cart shows items\n- Totals are correct')).toEqual([
      ['AC1', 'assigned', 'Cart shows items'],
      ['AC2', 'assigned', 'Totals are correct'],
    ]);
  });

  it('keeps wrapped lines and nested details with their criterion', () => {
    const text = 'Site\n\nRequirements:\n- Add navigation\n\nAcceptance criteria:\n- AC1: The menu shows\n  on every page\n- AC2: Links work:\n  - Home\n  - About\n- AC3: Page loads';
    expect(criteria(text)).toEqual([
      ['AC1', 'ticket', 'The menu shows on every page'],
      ['AC2', 'ticket', 'Links work: Home; About'],
      ['AC3', 'ticket', 'Page loads'],
    ]);
  });

  it('reads prose in an acceptance section as criteria, one per sentence', () => {
    const text = 'Site\n\nRequirements:\n- Add navigation\n\nAcceptance criteria\n\nThe page loads. The menu shows.';
    expect(criteria(text)).toEqual([
      ['AC1', 'assigned', 'The page loads.'],
      ['AC2', 'assigned', 'The menu shows.'],
    ]);
  });

  it('reads unbulleted "ACn:" lines as separate criteria', () => {
    const text = 'Site\n\nRequirements:\n- Add navigation\n\nAcceptance criteria:\nAC1: The page loads\nAC2: The menu shows';
    expect(criteria(text)).toEqual([
      ['AC1', 'ticket', 'The page loads'],
      ['AC2', 'ticket', 'The menu shows'],
    ]);
  });

  it('keeps an "ACn:" item under Requirements as a requirement', () => {
    const text = 'HVAC monitoring\n\nRequirements:\n\n* AC1: Air conditioner unit 1 must report its status.\n* AC2: Air conditioner unit 2 must report its status.';
    const parsed = parseTicketText(text);
    expect(parsed.requirements.map((r) => [r.id, r.text, r.section])).toEqual([
      ['R1', 'AC1: Air conditioner unit 1 must report its status.', 'Requirements'],
      ['R2', 'AC2: Air conditioner unit 2 must report its status.', 'Requirements'],
    ]);
    expect(parsed).not.toHaveProperty('acceptanceCriteria');
    expect(parsed.clarification.required).toBe(false);
  });

  it('keeps an "ACn:" item as a requirement in a ticket without section headings', () => {
    const text = 'Add CSV export\n\n- Export filtered rows\n- AC1: The file opens in a spreadsheet\nAC2: unbulleted line';
    expect(reqTexts(text)).toEqual(['Export filtered rows', 'AC1: The file opens in a spreadsheet AC2: unbulleted line']);
    expect(parseTicketText(text)).not.toHaveProperty('acceptanceCriteria');
  });

  it('reads the same "ACn:" items as criteria inside an acceptance criteria section', () => {
    const text = 'HVAC monitoring\n\nRequirements:\n* AC1: Air conditioner unit 1 must report its status.\n\nAcceptance criteria:\n* AC1: Unit 1 status is shown on the dashboard.';
    expect(reqTexts(text)).toEqual(['AC1: Air conditioner unit 1 must report its status.']);
    expect(criteria(text)).toEqual([['AC1', 'ticket', 'Unit 1 status is shown on the dashboard.']]);
  });

  it('ends the acceptance section at the next heading', () => {
    const text = 'Site\n\nAcceptance criteria:\n- AC1: Page loads\n\nRequirements:\n- Add navigation';
    expect(reqTexts(text)).toEqual(['Add navigation']);
    expect(criteria(text)).toEqual([['AC1', 'ticket', 'Page loads']]);
  });
});

describe('acceptance criteria: tickets without sections stay compatible', () => {
  it.each([
    ['Add CSV export\n\n- Export filtered rows\n- Use UTF-8'],
    ['Add CSV export to reports\n\nUsers need to download report data.\n\nRequirements:\n- Export the currently filtered rows\n- Use UTF-8 encoding'],
    ['Motor control\n\n- AC 230V supply must be supported\n- Use an AC motor'],
  ])('has no acceptanceCriteria field for %j', (text) => {
    const parsed = parseTicketText(text);
    expect(parsed).not.toHaveProperty('acceptanceCriteria');
    expect(parsed.requirements.length).toBeGreaterThan(0);
  });

  it('parses requirements exactly as before when there is no acceptance section', () => {
    expect(reqTexts('Motor control\n\n- AC 230V supply must be supported\n- Use an AC motor')).toEqual([
      'AC 230V supply must be supported',
      'Use an AC motor',
    ]);
  });

  it('accepts stored tickets that have no acceptanceCriteria field', () => {
    const legacy = makeTicket();
    expect(legacy).not.toHaveProperty('acceptanceCriteria');
    expect(validateTicket(legacy).ok).toBe(true);
  });
});

describe('acceptance criteria: empty sections', () => {
  it('flags an empty acceptance criteria section', () => {
    const text = 'Shop page for customers\n\nRequirements:\n- Add a cart\n\nAcceptance criteria:\n';
    const parsed = parseTicketText(text);
    expect(parsed.acceptanceCriteria).toEqual([]);
    expect(parsed.requirements.map((r) => r.text)).toEqual(['Add a cart']);
    expect(codes(text)).toEqual(['empty_acceptance_criteria']);
  });

  it('flags an acceptance section followed directly by another section', () => {
    const text = 'Shop page for customers\n\nRequirements:\n- Add a cart\n\nAcceptance criteria:\n\nNotes:\n- Ask design';
    expect(parseTicketText(text).acceptanceCriteria).toEqual([]);
    expect(codes(text)).toContain('empty_acceptance_criteria');
  });

  it('flags an empty requirements section as having no requirements, keeping the criteria', () => {
    const text = 'Shop page for customers\n\nRequirements:\n\nAcceptance criteria:\n- AC1: Cart shows items';
    expect(parseTicketText(text).requirements).toEqual([]);
    expect(criteria(text)).toEqual([['AC1', 'ticket', 'Cart shows items']]);
    expect(codes(text)).toEqual(['no_requirements']);
  });
});

describe('acceptance criteria: duplicate and malformed IDs', () => {
  const text = [
    'Shop page for customers',
    '',
    'Requirements:',
    '- Add a cart',
    '',
    'Acceptance criteria:',
    '- AC1: Cart shows items',
    '- AC1: Totals are correct',
    '- AC: Checkout opens',
    '- AC2 Discounts apply',
    '- Empty cart message shows',
    '- AC3:',
  ].join('\n');
  const parsed = parseTicketText(text);

  it('keeps the first owner of an ID and assigns new IDs after the highest one used', () => {
    expect(parsed.acceptanceCriteria?.map((c) => [c.id, c.idSource, c.text])).toEqual([
      ['AC1', 'ticket', 'Cart shows items'],
      ['AC2', 'assigned', 'Totals are correct'],
      ['AC3', 'assigned', 'AC: Checkout opens'],
      ['AC4', 'assigned', 'AC2 Discounts apply'],
      ['AC5', 'assigned', 'Empty cart message shows'],
    ]);
  });

  it('flags duplicate, malformed and empty labels with their lines', () => {
    expect(parsed.clarification.required).toBe(true);
    expect(parsed.clarification.reasons).toEqual([
      {
        code: 'acceptance_criterion_ids',
        message: expect.stringMatching(/duplicated, malformed, without text/) as unknown,
        lines: [7, 8, 9, 10, 12],
      },
    ]);
  });

  it('produces IDs that are unique and pass ticket validation', () => {
    const ticket = ticketFrom(text);
    expect(new Set(ticket.acceptanceCriteria?.map((c) => c.id)).size).toBe(5);
    expect(ticket.status).toBe('needs_clarification');
    expect(validateTicket(ticket).ok).toBe(true);
  });

  it('does not let an unlabelled criterion take an ID the ticket uses later', () => {
    const { criteria: settled } = finalizeCriteria([criterionDraft('First', 1, 'list'), criterionDraft('AC1: Second', 2, 'list')]);
    expect(settled.map((c) => [c.id, c.idSource])).toEqual([['AC2', 'assigned'], ['AC1', 'ticket']]);
  });
});

describe('validateTicket: acceptance criteria', () => {
  const criterion = { id: 'AC1', idSource: 'ticket', text: 'Page loads', line: 3, source: 'list' };

  it('accepts valid criteria and an empty list', () => {
    expect(validateTicket(makeTicket({ acceptanceCriteria: [criterion] })).ok).toBe(true);
    expect(validateTicket(makeTicket({ acceptanceCriteria: [] })).ok).toBe(true);
  });

  it.each([
    ['not an array', 'yes', 'acceptanceCriteria'],
    ['a bad id', [{ ...criterion, id: 'R1' }], 'acceptanceCriteria[0].id'],
    ['a duplicate id', [criterion, { ...criterion, line: 4 }], 'acceptanceCriteria[1].id'],
    ['a bad idSource', [{ ...criterion, idSource: 'guessed' }], 'acceptanceCriteria[0].idSource'],
    ['empty text', [{ ...criterion, text: ' ' }], 'acceptanceCriteria[0].text'],
    ['a bad line', [{ ...criterion, line: 0 }], 'acceptanceCriteria[0].line'],
    ['a bad source', [{ ...criterion, source: 'model' }], 'acceptanceCriteria[0].source'],
  ])('rejects %s', (_label, acceptanceCriteria, path) => {
    const result = validateTicket(makeTicket({ acceptanceCriteria }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.map((i) => i.path)).toContain(path);
  });

  it('accepts the new clarification codes', () => {
    const ticket = makeTicket({
      status: 'needs_clarification',
      clarification: { required: true, reasons: [{ code: 'empty_acceptance_criteria', message: 'x' }, { code: 'acceptance_criterion_ids', message: 'y', lines: [3] }] },
    });
    expect(validateTicket(ticket).ok).toBe(true);
  });
});
