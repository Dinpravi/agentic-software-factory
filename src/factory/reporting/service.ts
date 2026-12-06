import type { ExecutionResult, ImplementationPlan, Result, TicketReport, ValidationResult } from '../../types/index.js';
import type { SkippedRunFile } from '../runs/repository.js';
import { selectDefaultExecution } from '../runs/select.js';
import { assembleReport } from './assemble.js';
import { fail, type ReportDeps, type ReportError, type ReportOptions } from './contracts.js';

export { assembleReport } from './assemble.js';
export type { ReportDeps, ReportError, ReportErrorCode, ReportOptions, ReportSources } from './contracts.js';
export { durationMs, redactDeep } from './sections.js';

const skippedNote = (what: string) => (s: SkippedRunFile) => `${what} ${s.file} was skipped: ${s.reason}`;

/**
 * Builds a report for a ticket from stored records:
 * 1. the ticket (required);
 * 2. its execution (`executionId`, or the newest that changed files);
 * 3. the plan from that execution's record;
 * 4. the newest validation report of that execution;
 * 5. the safety decision recorded at execution (or assessed now when none was recorded).
 *
 * Missing or corrupt records never count as success: they are reported as
 * unavailable, listed in `recordWarnings`, and the overall status reflects
 * them. Nothing here writes, runs processes or touches the workspace.
 */
export function generateTicketReport(ticketId: string, options: ReportOptions, deps: ReportDeps): Result<TicketReport, ReportError> {
  const { sources } = deps;
  const ticket = sources.getTicket(ticketId);
  if (!ticket.ok) {
    const code = ticket.error.code === 'invalid_id' ? 'invalid_id' : ticket.error.code === 'not_found' ? 'ticket_not_found' : ticket.error.code === 'io' ? 'io' : 'ticket_invalid';
    return fail(code, ticket.error.message, ticket.error.issues);
  }

  const warnings: string[] = [];
  let execution: ExecutionResult | undefined;
  let others: ExecutionResult[] = [];
  const all = sources.findExecutions(ticket.value.id);
  if (!all.ok) return fail('io', all.error.message);
  warnings.push(...all.value.skipped.map(skippedNote('Execution result')));
  if (options.executionId !== undefined) {
    const found = sources.getExecutionResult(options.executionId);
    if (!found.ok) {
      const code = found.error.code === 'invalid_id' ? 'invalid_id' : found.error.code === 'not_found' ? 'execution_not_found' : found.error.code === 'io' ? 'io' : 'execution_invalid';
      return fail(code, found.error.message, found.error.issues);
    }
    if (found.value.ticketId !== ticket.value.id) return fail('execution_invalid', `Execution ${found.value.executionId} belongs to ticket ${found.value.ticketId}, not ${ticket.value.id}.`);
    execution = found.value;
  } else {
    const chosen = selectDefaultExecution(all.value.executions);
    execution = chosen.execution;
    if (chosen.skippedNewer && execution) warnings.push(`Reporting on execution ${execution.executionId}, the newest that changed files; newer executions changed nothing.`);
  }
  others = all.value.executions.filter((e) => e.executionId !== execution?.executionId);
  // Corrupt execution files of this ticket cannot be attributed; if nothing usable remains, the result is unavailable.
  const executionUnavailable = execution === undefined && all.value.skipped.length > 0;

  let plan: ImplementationPlan | undefined;
  let planReason: string | undefined;
  if (execution !== undefined) {
    const record = sources.getExecutionRecord(execution.executionId, ticket.value);
    if (record.ok) plan = record.value.plan;
    else {
      planReason = record.error.code === 'not_found'
        ? `No execution record exists for ${execution.executionId} (executions made before records existed have none).`
        : `The execution record for ${execution.executionId} could not be used: ${record.error.message}`;
      if (record.error.code !== 'not_found') warnings.push(planReason);
    }
  } else {
    planReason = 'Nothing was executed, so no plan was recorded.';
  }

  let validation: ValidationResult | undefined;
  let otherValidations: string[] = [];
  let validationMissing: 'not_validated' | 'unavailable' = 'not_validated';
  let validationReason = execution === undefined ? 'Nothing was executed, so nothing was validated.' : `Execution ${execution.executionId} has not been independently validated.`;
  if (execution !== undefined) {
    const found = sources.findValidations(ticket.value.id);
    if (!found.ok) {
      validationMissing = 'unavailable';
      validationReason = `Validation reports could not be listed: ${found.error.message}`;
      warnings.push(validationReason);
    } else {
      warnings.push(...found.value.skipped.map(skippedNote('Validation report')));
      const mine = found.value.validations.filter((v) => v.executionId === execution?.executionId);
      validation = mine[0];
      otherValidations = mine.slice(1).map((v) => v.validationId);
      if (validation === undefined && found.value.skipped.length > 0) {
        validationMissing = 'unavailable';
        validationReason = `No usable validation report was found for ${execution.executionId}; ${found.value.skipped.length} validation file(s) could not be read.`;
      }
    }
  }

  return assembleReport(
    {
      ticket: ticket.value,
      execution,
      executionUnavailable,
      ...(executionUnavailable ? { executionReason: `${all.value.skipped.length} execution file(s) could not be read.` } : {}),
      otherExecutions: others,
      plan,
      ...(planReason !== undefined ? { planReason } : {}),
      validation,
      validationMissing,
      validationReason,
      otherValidations,
      recordWarnings: warnings,
    },
    deps,
  );
}
