import type { Ticket } from '../../src/types/index.js';

let counter = 0;

/** A valid ticket for tests; override any field. IDs are unique per call. */
export function makeTicket(overrides: Partial<Record<keyof Ticket, unknown>> = {}): Ticket {
  counter++;
  return {
    schemaVersion: 1,
    id: `T-20261205-${counter.toString(16).padStart(12, '0')}`,
    title: 'Add CSV export',
    titleSource: 'first_line',
    description: 'Add CSV export\n\n- Export filtered rows\n- Use UTF-8',
    requirements: [
      { id: 'R1', text: 'Export filtered rows', line: 3, source: 'list' },
      { id: 'R2', text: 'Use UTF-8', line: 4, source: 'list' },
    ],
    status: 'new',
    createdAt: '2026-12-05T09:30:00.000Z',
    clarification: { required: false, reasons: [] },
    ...overrides,
  } as Ticket;
}

/** Regression fixture from Demo 1: separate Requirements and Acceptance criteria sections. */
export const DEMO_1_TICKET = [
  'Apex Industrial homepage',
  '',
  'Requirements:',
  '',
  '1. Create a professional homepage.',
  '2. Add a hero section.',
  '3. Display three featured products.',
  '',
  'Acceptance criteria:',
  '',
  '* AC1: Homepage renders successfully.',
  '* AC2: Navigation links work.',
  '* AC3: Three featured products are displayed.',
  '',
].join('\n');
