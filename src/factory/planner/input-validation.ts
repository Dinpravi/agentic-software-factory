import type { Result, Ticket, TicketStatus } from '../../types/index.js';
import { validateTicket } from '../tickets/validation.js';
import { invalidInput, type PlannerError } from './errors.js';

/** Ticket statuses that can still be planned. A finished ticket is not re-planned. */
export const PLANNABLE_TICKET_STATUSES: readonly TicketStatus[] = [
  'new',
  'needs_clarification',
  'in_progress',
  'failed',
];

/**
 * Checks that the planner was given a valid ticket from the ingestion module.
 * Reuses the ticket validator, so the planner accepts exactly what the
 * repository would accept, and nothing else.
 */
export function validatePlannerInput(value: unknown): Result<Ticket, PlannerError> {
  const validation = validateTicket(value);
  if (!validation.ok) {
    return { ok: false, error: invalidInput('Planner input is not a valid ticket.', validation.error) };
  }
  const ticket = validation.value;
  if (!PLANNABLE_TICKET_STATUSES.includes(ticket.status)) {
    return {
      ok: false,
      error: invalidInput(`Ticket ${ticket.id} has status "${ticket.status}" and cannot be planned.`, [
        { path: 'status', message: `must be one of ${PLANNABLE_TICKET_STATUSES.join(', ')}` },
      ]),
    };
  }
  return { ok: true, value: ticket };
}
