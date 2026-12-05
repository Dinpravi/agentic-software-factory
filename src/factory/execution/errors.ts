import type { ValidationIssue } from '../../types/index.js';
import { formatValidationIssues } from '../tickets/validation.js';

/**
 * Errors returned instead of an ExecutionResult. Only for problems with the
 * request itself: every runtime outcome (workspace problems, provider
 * failures, cancellation) is reported as an ExecutionResult with a status.
 * - invalid_input: the ticket or plan is not valid.
 * - internal_error: the service produced a result that failed its own checks (a bug).
 */
export interface ExecutionError {
  readonly code: 'invalid_input' | 'internal_error';
  readonly message: string;
  readonly issues?: readonly ValidationIssue[];
}

export function describeExecutionError(error: ExecutionError): string {
  return error.issues && error.issues.length > 0
    ? `${error.message}\n${formatValidationIssues(error.issues)}`
    : error.message;
}
