import type { ValidationIssue } from '../../types/index.js';
import { formatValidationIssues } from '../tickets/validation.js';

/**
 * Errors returned instead of a ValidationResult, only for problems with the
 * request itself. Every runtime outcome (unusable workspace, failing tests,
 * cancellation) is a ValidationResult with a status.
 * - invalid_input: the ticket, execution result or record is not valid, or
 *   they do not belong together.
 * - internal_error: the service produced a result that failed its own checks (a bug).
 */
export interface ValidationError {
  readonly code: 'invalid_input' | 'internal_error';
  readonly message: string;
  readonly issues?: readonly ValidationIssue[];
}

export function describeValidationError(error: ValidationError): string {
  return error.issues && error.issues.length > 0
    ? `${error.message}\n${formatValidationIssues(error.issues)}`
    : error.message;
}
