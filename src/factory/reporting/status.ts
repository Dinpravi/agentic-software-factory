import type { ReportCriterion, ReportExecution, ReportOverall, ReportPlanning, ReportSafety, ReportValidation } from '../../types/index.js';

/**
 * The overall status of a ticket report, decided deterministically from the
 * recorded statuses. The rules are checked in this order; the first one that
 * applies decides. The original execution and validation statuses are kept
 * in the report unchanged.
 */
export const OVERALL_STATUS_RULES = [
  { id: 'R1', status: 'blocked', rule: 'The safety decision is "blocked".' },
  { id: 'R2', status: 'needs_clarification', rule: 'The execution ended in needs_clarification, or nothing was executed and the ticket or plan needs clarification.' },
  { id: 'R3', status: 'not_verifiable', rule: 'The ticket has not been executed, or its execution result is unavailable.' },
  { id: 'R4', status: 'failed', rule: 'The execution failed or was cancelled.' },
  { id: 'R5', status: 'blocked', rule: 'The execution was blocked (safety review required, unusable workspace, or provider blockers).' },
  { id: 'R6', status: 'failed', rule: 'Independent validation failed, or an acceptance criterion failed.' },
  { id: 'R7', status: 'not_verifiable', rule: 'There is no usable independent validation of this execution (missing, corrupt, blocked or cancelled).' },
  { id: 'R8', status: 'not_verifiable', rule: 'Validation could not verify any acceptance criterion (validation status not_verifiable).' },
  { id: 'R9', status: 'partially_completed', rule: 'Validation passed only some acceptance criteria, or the execution itself was only partially completed.' },
  { id: 'R10', status: 'completed', rule: 'The execution completed, validation passed, and every acceptance criterion passed with test evidence.' },
  { id: 'R11', status: 'not_verifiable', rule: 'Anything else (for example a passed validation without acceptance criteria): not shown as completed.' },
] as const;

export interface OverallStatusInputs {
  readonly ticketNeedsClarification: boolean;
  readonly planning: Pick<ReportPlanning, 'status'>;
  readonly safety: Pick<ReportSafety, 'decision'>;
  readonly execution: Pick<ReportExecution, 'status'>;
  readonly validation: Pick<ReportValidation, 'status'>;
  readonly criteria: readonly Pick<ReportCriterion, 'status' | 'evidence'>[];
}

function decided(id: (typeof OVERALL_STATUS_RULES)[number]['id'], reason: string): ReportOverall {
  const rule = OVERALL_STATUS_RULES.find((r) => r.id === id);
  if (rule === undefined) throw new Error(`unknown status rule ${id}`);
  return { status: rule.status, rule: `${rule.id}: ${rule.rule}`, reason };
}

export function decideOverallStatus(input: OverallStatusInputs): ReportOverall {
  const { execution, validation, criteria } = input;
  if (input.safety.decision === 'blocked') return decided('R1', 'The safety policy blocks this ticket.');

  const executed = execution.status !== 'not_executed' && execution.status !== 'unavailable';
  if (execution.status === 'needs_clarification' || (!executed && (input.ticketNeedsClarification || input.planning.status === 'needs_clarification'))) {
    return decided('R2', 'The ticket needs clarification before it can be implemented.');
  }
  if (!executed) {
    return decided('R3', execution.status === 'unavailable' ? 'The execution result is unavailable, so nothing can be confirmed.' : 'The ticket has not been executed.');
  }
  if (execution.status === 'failed' || execution.status === 'cancelled') return decided('R4', `The execution ${execution.status === 'failed' ? 'failed' : 'was cancelled'}.`);
  if (execution.status === 'blocked') return decided('R5', 'The execution was blocked.');

  const failedCriteria = criteria.filter((c) => c.status === 'failed').length;
  if (validation.status === 'failed' || failedCriteria > 0) {
    return decided('R6', failedCriteria > 0 ? `${failedCriteria} acceptance criterion(s) failed.` : 'Independent validation failed.');
  }
  if (validation.status === 'not_validated' || validation.status === 'unavailable' || validation.status === 'blocked' || validation.status === 'cancelled') {
    const why = validation.status === 'not_validated' ? 'has not been independently validated' : validation.status === 'unavailable' ? 'has no usable validation report' : `could not be validated (validation ${validation.status})`;
    return decided('R7', `The execution ${execution.status === 'partially_completed' ? '(partially completed) ' : ''}${why}; its result is unverified.`);
  }
  if (validation.status === 'not_verifiable') return decided('R8', 'Validation found no failures but could not verify any acceptance criterion.');

  const passed = criteria.filter((c) => c.status === 'passed' && c.evidence.length > 0).length;
  if (validation.status === 'partially_passed' || execution.status === 'partially_completed') {
    return decided('R9', `${passed} of ${criteria.length} acceptance criteria passed with evidence${execution.status === 'partially_completed' ? '; the execution was only partially completed' : ''}.`);
  }
  if (validation.status === 'passed' && execution.status === 'completed' && criteria.length > 0 && passed === criteria.length) {
    return decided('R10', `All ${criteria.length} acceptance criteria passed with test evidence.`);
  }
  return decided('R11', 'The records do not show verified completion.');
}
