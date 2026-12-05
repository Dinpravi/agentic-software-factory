import type { ExecutionRecord, ExecutionResult, Result, Ticket } from '../../types/index.js';
import { validateExecutionRecord } from '../execution/record.js';
import { validateExecutionResult } from '../execution/validation.js';
import { validateTicket } from '../tickets/validation.js';
import type { ValidationError } from './errors.js';

export interface ValidationInput {
  readonly ticket: Ticket;
  readonly execution: ExecutionResult;
  readonly record: ExecutionRecord;
}

function prefixed(prefix: string, issues: readonly { path: string; message: string }[]) {
  return issues.map((i) => ({ path: `${prefix}${i.path ? `.${i.path}` : ''}`, message: i.message }));
}

/**
 * Re-validates everything the validator is given (it may come from disk) and
 * checks that the ticket, execution result and record belong together.
 */
export function validateValidationInput(value: {
  readonly ticket: unknown;
  readonly execution: unknown;
  readonly record: unknown;
}): Result<ValidationInput, ValidationError> {
  const ticket = validateTicket(value.ticket);
  if (!ticket.ok) return { ok: false, error: { code: 'invalid_input', message: 'The ticket is not valid.', issues: prefixed('ticket', ticket.error) } };
  const execution = validateExecutionResult(value.execution);
  if (!execution.ok) {
    return { ok: false, error: { code: 'invalid_input', message: 'The execution result is not valid.', issues: prefixed('execution', execution.error) } };
  }
  const record = validateExecutionRecord(value.record, ticket.value);
  if (!record.ok) {
    return { ok: false, error: { code: 'invalid_input', message: 'The execution record is not valid.', issues: prefixed('record', record.error) } };
  }
  const issues = [
    ...(execution.value.ticketId !== ticket.value.id ? [{ path: 'execution.ticketId', message: `must be ${ticket.value.id}` }] : []),
    ...(record.value.executionId !== execution.value.executionId ? [{ path: 'record.executionId', message: `must be ${execution.value.executionId}` }] : []),
  ];
  if (issues.length > 0) return { ok: false, error: { code: 'invalid_input', message: 'The ticket, execution result and record do not belong together.', issues } };
  return { ok: true, value: { ticket: ticket.value, execution: execution.value, record: record.value } };
}
