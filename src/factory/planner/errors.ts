import type { ValidationIssue } from '../../types/index.js';
import { formatValidationIssues } from '../tickets/validation.js';

/**
 * Why planning failed.
 * - invalid_input: the value given to the planner is not a usable ticket.
 * - provider_failed: the provider returned an error or threw.
 * - invalid_plan: the provider's output failed validation and was rejected.
 */
export type PlannerErrorCode = 'invalid_input' | 'provider_failed' | 'invalid_plan';

export interface PlannerError {
  readonly code: PlannerErrorCode;
  readonly message: string;
  readonly issues?: readonly ValidationIssue[];
  /** For provider_failed: whether retrying might help. */
  readonly retryable?: boolean;
}

export function invalidInput(message: string, issues?: readonly ValidationIssue[]): PlannerError {
  return { code: 'invalid_input', message, ...(issues ? { issues } : {}) };
}

export function providerFailed(provider: string, detail: string, retryable: boolean): PlannerError {
  return { code: 'provider_failed', message: `Planner provider "${provider}" failed: ${detail}`, retryable };
}

export function invalidPlan(provider: string, issues: readonly ValidationIssue[]): PlannerError {
  return {
    code: 'invalid_plan',
    message: `Planner provider "${provider}" returned a malformed plan; it was rejected.`,
    issues,
  };
}

/** One readable message for a planner error, including validation details. */
export function describePlannerError(error: PlannerError): string {
  const lines = [error.message];
  if (error.issues && error.issues.length > 0) lines.push(formatValidationIssues(error.issues));
  if (error.code === 'provider_failed' && error.retryable) lines.push('Retrying later may succeed.');
  return lines.join('\n');
}
