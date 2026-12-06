import type { ClockPort } from '../../adapters/clock.js';
import type { SafetyEngine } from '../../safety/engine.js';
import type { ExecutionRecord, ExecutionResult, Result, Ticket, ValidationIssue, ValidationResult } from '../../types/index.js';
import type { RunsError, SkippedRunFile } from '../runs/repository.js';
import type { RepositoryError } from '../tickets/repository.js';

/** Where reports read records from. RunsRepository and FileTicketRepository implement it. */
export interface ReportSources {
  getTicket(ticketId: string): Result<Ticket, RepositoryError>;
  findExecutions(ticketId: string): Result<{ executions: ExecutionResult[]; skipped: SkippedRunFile[] }, RunsError>;
  getExecutionResult(executionId: string): Result<ExecutionResult, RunsError>;
  getExecutionRecord(executionId: string, ticket: Ticket): Result<ExecutionRecord, RunsError>;
  findValidations(ticketId: string): Result<{ validations: ValidationResult[]; skipped: SkippedRunFile[] }, RunsError>;
}

export interface ReportDeps {
  readonly sources: ReportSources;
  /** The central Safety Engine, used only when no decision was recorded at execution. */
  readonly safety: SafetyEngine;
  readonly clock: ClockPort;
  readonly generateId: () => string;
  /** Environment whose sensitive values are redacted from the report. Never stored. */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export interface ReportOptions {
  /** Report on this execution instead of the default (newest that changed files). */
  readonly executionId?: string;
}

export type ReportErrorCode = 'invalid_id' | 'ticket_not_found' | 'ticket_invalid' | 'execution_not_found' | 'execution_invalid' | 'io' | 'internal_error';

export interface ReportError {
  readonly code: ReportErrorCode;
  readonly message: string;
  readonly issues?: readonly ValidationIssue[];
}

export function fail(code: ReportErrorCode, message: string, issues?: readonly ValidationIssue[]): { ok: false; error: ReportError } {
  return { ok: false, error: { code, message, ...(issues ? { issues } : {}) } };
}
