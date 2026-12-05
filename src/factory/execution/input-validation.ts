import type { ImplementationPlan, Result, Ticket } from '../../types/index.js';
import { PLANNABLE_TICKET_STATUSES } from '../planner/input-validation.js';
import { validateImplementationPlan } from '../planner/plan-validation.js';
import { validateTicket } from '../tickets/validation.js';
import type { ExecutionError } from './errors.js';

export interface ExecutionInput {
  readonly ticket: Ticket;
  readonly plan: ImplementationPlan;
}

/**
 * Checks that the executor was given a valid ticket and a valid plan made for
 * that ticket. Reuses the ticket and plan validators, so a plan is accepted
 * here exactly when the planner service would have produced it.
 *
 * A plan that needs clarification is valid input: the service answers it
 * with a `needs_clarification` result instead of executing it.
 */
export function validateExecutionInput(value: { readonly ticket: unknown; readonly plan: unknown }): Result<ExecutionInput, ExecutionError> {
  const ticket = validateTicket(value.ticket);
  if (!ticket.ok) {
    return { ok: false, error: { code: 'invalid_input', message: 'Execution input: the ticket is not valid.', issues: ticket.error } };
  }
  if (!PLANNABLE_TICKET_STATUSES.includes(ticket.value.status)) {
    return {
      ok: false,
      error: {
        code: 'invalid_input',
        message: `Ticket ${ticket.value.id} has status "${ticket.value.status}" and cannot be executed.`,
        issues: [{ path: 'ticket.status', message: `must be one of ${PLANNABLE_TICKET_STATUSES.join(', ')}` }],
      },
    };
  }
  const plan = validateImplementationPlan(value.plan, { ticket: ticket.value });
  if (!plan.ok) {
    return {
      ok: false,
      error: {
        code: 'invalid_input',
        message: 'Execution input: the plan is not a valid plan for this ticket.',
        issues: plan.error.map((i) => ({ ...i, path: i.path === '' ? 'plan' : `plan.${i.path}` })),
      },
    };
  }
  return { ok: true, value: { ticket: ticket.value, plan: plan.value } };
}
