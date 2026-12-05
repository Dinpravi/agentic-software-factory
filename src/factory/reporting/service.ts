import type { ClockPort } from '../../adapters/clock.js';
import type { SafetyEngine } from '../../safety/engine.js';
import { formatFinding } from '../../safety/policy.js';
import { redactSecrets } from '../../safety/redact.js';
import {
  REPORT_SCHEMA_VERSION,
  type ExecutionRecord,
  type ExecutionResult,
  type ImplementationPlan,
  type ReportCheck,
  type ReportCriterion,
  type ReportExecution,
  type ReportPlanning,
  type ReportSafety,
  type ReportUsage,
  type ReportValidation,
  type Result,
  type Ticket,
  type TicketReport,
  type ValidationIssue,
  type ValidationResult,
} from '../../types/index.js';
import type { RunsError, SkippedRunFile } from '../runs/repository.js';
import { selectDefaultExecution } from '../runs/select.js';
import type { RepositoryError } from '../tickets/repository.js';
import { decideOverallStatus } from './status.js';
import { validateTicketReport } from './validation.js';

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

const MAX_LIST = 200;
const MAX_DIAGNOSTICS = 50;

function fail(code: ReportErrorCode, message: string, issues?: readonly ValidationIssue[]): { ok: false; error: ReportError } {
  return { ok: false, error: { code, message, ...(issues ? { issues } : {}) } };
}

/** Milliseconds between two recorded ISO timestamps; null when either is missing or the span is not plausible. */
export function durationMs(start: string | undefined, end: string | undefined): number | null {
  if (start === undefined || end === undefined) return null;
  const ms = Date.parse(end) - Date.parse(start);
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}

/** Applies the factory's redaction to every string in a JSON-like value. */
export function redactDeep<T>(value: T, env: Readonly<Record<string, string | undefined>> = {}): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return redactSecrets(v, env);
    if (Array.isArray(v)) return v.map(walk);
    if (typeof v === 'object' && v !== null) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value) as T;
}

function planningFrom(plan: ImplementationPlan | undefined, reason: string | undefined): ReportPlanning {
  if (plan === undefined) return { status: 'unavailable', source: 'unavailable', reason: reason ?? 'No plan was recorded.' };
  return {
    status: plan.status,
    source: 'execution_record',
    generatedBy: { provider: plan.generatedBy.provider, method: plan.generatedBy.method },
    generatedAt: plan.createdAt,
    summary: plan.summary,
    stepCount: plan.steps.length,
    acceptanceCriterionCount: plan.acceptanceCriteria.length,
  };
}

function executionFrom(execution: ExecutionResult | undefined, others: readonly ExecutionResult[], reason: string | undefined, unavailable: boolean): ReportExecution {
  const otherExecutions = others.slice(0, MAX_LIST).map((e) => ({ executionId: e.executionId, status: e.status, completedAt: e.completedAt }));
  if (execution === undefined) {
    return {
      status: unavailable ? 'unavailable' : 'not_executed',
      executionId: null,
      durationMs: null,
      files: { created: [], modified: [], deleted: [] },
      completedSteps: [],
      unfinishedSteps: [],
      failedSteps: [],
      blockedSteps: [],
      diagnostics: [],
      otherExecutions,
      ...(reason !== undefined ? { reason } : {}),
    };
  }
  return {
    status: execution.status,
    executionId: execution.executionId,
    provider: execution.provider,
    startedAt: execution.startedAt,
    completedAt: execution.completedAt,
    durationMs: durationMs(execution.startedAt, execution.completedAt),
    files: {
      created: execution.files.created.slice(0, MAX_LIST),
      modified: execution.files.modified.slice(0, MAX_LIST),
      deleted: execution.files.deleted.slice(0, MAX_LIST),
    },
    completedSteps: execution.completedSteps,
    unfinishedSteps: execution.unfinishedSteps,
    failedSteps: execution.failedSteps,
    blockedSteps: execution.blockedSteps,
    ...(execution.summary !== undefined ? { providerSummary: execution.summary } : {}),
    ...(execution.standIns !== undefined && execution.standIns.length > 0 ? { standIns: execution.standIns.slice(0, MAX_LIST) } : {}),
    ...(execution.error ? { error: { code: execution.error.code, message: execution.error.message } } : {}),
    diagnostics: execution.diagnostics.slice(0, MAX_DIAGNOSTICS),
    otherExecutions,
  };
}

function checksOf(validation: ValidationResult, status: 'passed' | 'failed' | 'skipped'): ReportCheck[] {
  return validation.checks.filter((c) => c.status === status).slice(0, MAX_LIST).map((c) => ({ id: c.id, message: c.message, basis: c.basis }));
}

function validationFrom(validation: ValidationResult | undefined, others: readonly string[], status: 'not_validated' | 'unavailable', reason: string): ReportValidation {
  if (validation === undefined) {
    return { status, validationId: null, durationMs: null, checksPassed: [], checksFailed: [], checksSkipped: [], errors: [], warnings: [], otherValidations: [...others], reason };
  }
  return {
    status: validation.status,
    validationId: validation.validationId,
    startedAt: validation.startedAt,
    completedAt: validation.completedAt,
    durationMs: durationMs(validation.startedAt, validation.completedAt),
    testExecution: validation.testPolicy.execution,
    checksPassed: checksOf(validation, 'passed'),
    checksFailed: checksOf(validation, 'failed'),
    checksSkipped: checksOf(validation, 'skipped'),
    errors: validation.errors.map((e) => `${e.code}: ${e.message}`),
    warnings: validation.warnings.slice(0, MAX_LIST),
    otherValidations: [...others],
  };
}

function criteriaFrom(validation: ValidationResult | undefined, plan: ImplementationPlan | undefined): ReportCriterion[] {
  if (validation !== undefined) {
    return validation.acceptanceCriteria.map((c) => ({
      id: c.id,
      description: c.description,
      // A "passed" criterion without evidence is not shown as passed.
      status: c.status === 'passed' && c.evidence.length === 0 ? 'unverified' : c.status,
      evidence: [...c.evidence],
      reason: c.reason,
    }));
  }
  return (plan?.acceptanceCriteria ?? []).map((c) => ({
    id: c.id,
    description: c.description,
    status: 'unverified',
    evidence: [],
    reason: 'Not independently validated: no validation report exists for this execution.',
  }));
}

function usageFrom(execution: ExecutionResult | undefined): ReportUsage {
  const u = execution?.usage;
  return {
    execution: u === undefined
      ? { status: 'not_recorded' }
      : {
          status: 'provider_reported',
          costUsd: u.costUsd ?? null,
          inputTokens: u.inputTokens ?? null,
          outputTokens: u.outputTokens ?? null,
          cacheReadInputTokens: u.cacheReadInputTokens ?? null,
          cacheCreationInputTokens: u.cacheCreationInputTokens ?? null,
          numTurns: u.numTurns ?? null,
        },
    planning: { status: 'not_recorded' },
    validation: { status: 'not_applicable' },
  };
}

function issuesFor(report: Omit<TicketReport, 'outstandingIssues' | 'limitations' | 'overall' | 'reportId' | 'createdAt' | 'schemaVersion' | 'providerClaimsUsedAsEvidence'>): string[] {
  const { safety, planning, execution, validation, acceptanceCriteria, ticket } = report;
  const issues: string[] = [];
  if (safety.decision === 'blocked' || safety.decision === 'requires_review') {
    issues.push(`Safety: ${safety.summary}`, ...safety.findings.map((f) => `Safety finding: ${formatFinding(f)}`));
  }
  if (safety.reviewAccepted) issues.push('The safety review was accepted manually (--accept-review); the findings above were not resolved by changing the ticket.');
  if (ticket.needsClarification) issues.push('The ticket needs clarification.');
  if (planning.status === 'needs_clarification') issues.push('The plan needs clarification.');
  if (execution.status === 'not_executed') issues.push('The ticket has not been executed.');
  if (execution.status === 'unavailable') issues.push(`The execution result is unavailable${execution.reason ? `: ${execution.reason}` : '.'}`);
  if (execution.error) issues.push(`Execution error (${execution.error.code}): ${execution.error.message}`);
  for (const standIn of execution.standIns ?? []) {
    issues.push(`Uses a local stand-in instead of a real external system (reported by the provider; connect the real system before production): ${standIn}`);
  }
  for (const [label, steps] of [['failed', execution.failedSteps], ['blocked', execution.blockedSteps], ['unfinished', execution.unfinishedSteps]] as const) {
    if (steps.length > 0 && execution.status !== 'not_executed') issues.push(`Plan steps ${label}: ${steps.join(', ')}.`);
  }
  if (execution.executionId !== null && (validation.status === 'not_validated' || validation.status === 'unavailable')) {
    issues.push(`${validation.reason ?? 'Not independently validated.'} Run "factory validate ${ticket.id} --execution ${execution.executionId}".`);
  }
  if (validation.status !== 'not_validated' && validation.status !== 'unavailable' && validation.testExecution === 'disabled') {
    issues.push('Validation ran without test execution (--run-tests), so no acceptance criterion has test evidence.');
  }
  for (const check of validation.checksFailed) issues.push(`Failed check ${check.id}: ${check.message}`);
  for (const error of validation.errors) issues.push(`Validation error: ${error}`);
  for (const c of acceptanceCriteria) {
    if (c.status !== 'passed') issues.push(`${c.id} ${c.status}: ${c.reason}`);
  }
  for (const warning of report.recordWarnings) issues.push(`Record problem: ${warning}`);
  return [...new Set(issues)].slice(0, MAX_LIST);
}

function limitationsFor(report: Pick<TicketReport, 'safety' | 'usage' | 'validation' | 'execution'>): string[] {
  const out = [
    'Acceptance criteria count as passed only through executed test cases that declare them; a test that declares a criterion but checks the wrong thing still counts.',
    "The execution provider's summary and step claims are reported as claims, never as evidence.",
    'The safety assessment is keyword-based; it is a gate in front of the technical restrictions, not proof that the ticket is safe.',
  ];
  if (report.safety.source === 'assessed_now') {
    out.push('No safety decision was recorded at execution time; the decision shown was assessed now with the current policy.');
  }
  out.push(
    report.usage.execution.status === 'provider_reported'
      ? 'Cost and token figures are as reported by the Claude Code CLI for the execution call (approximate, not verified). Planning cost is not recorded.'
      : 'No cost or token usage was recorded for this execution; none is estimated. Planning cost is not recorded.',
  );
  out.push('Durations are the recorded execution and validation times only; time between stages is not included.');
  return out;
}

/** Turns loaded records into a report. Pure apart from the clock and ID generator. */
export function assembleReport(
  parts: {
    readonly ticket: Ticket;
    readonly execution: ExecutionResult | undefined;
    readonly executionUnavailable: boolean;
    readonly executionReason?: string;
    readonly otherExecutions: readonly ExecutionResult[];
    readonly plan: ImplementationPlan | undefined;
    readonly planReason?: string;
    readonly validation: ValidationResult | undefined;
    readonly validationMissing: 'not_validated' | 'unavailable';
    readonly validationReason: string;
    readonly otherValidations: readonly string[];
    readonly recordWarnings: readonly string[];
  },
  deps: Pick<ReportDeps, 'safety' | 'clock' | 'generateId' | 'env'>,
): Result<TicketReport, ReportError> {
  const { ticket, execution, plan, validation } = parts;
  const recorded = execution?.safety;
  const safety: ReportSafety = recorded !== undefined
    ? { decision: recorded.decision, source: 'execution', reviewAccepted: recorded.reviewAccepted, summary: recorded.summary, findings: [...recorded.findings] }
    : (() => {
        const now = deps.safety.assessTicket(ticket, plan);
        return { decision: now.decision, source: 'assessed_now' as const, reviewAccepted: false, summary: now.summary, findings: [...now.findings] };
      })();

  const planning = planningFrom(plan, parts.planReason);
  const executionReport = executionFrom(execution, parts.otherExecutions, parts.executionReason, parts.executionUnavailable);
  const validationReport = validationFrom(validation, parts.otherValidations, parts.validationMissing, parts.validationReason);
  const acceptanceCriteria = criteriaFrom(validation, plan);
  const duration = {
    executionMs: executionReport.durationMs,
    validationMs: validationReport.durationMs,
    recordedTotalMs: executionReport.durationMs === null && validationReport.durationMs === null ? null : (executionReport.durationMs ?? 0) + (validationReport.durationMs ?? 0),
  };
  const body = {
    ticketId: ticket.id,
    ticket: {
      id: ticket.id,
      title: ticket.title,
      description: ticket.description,
      status: ticket.status,
      createdAt: ticket.createdAt,
      requirements: ticket.requirements.map((r) => ({ id: r.id, text: r.text })),
      needsClarification: ticket.clarification.required,
    },
    planning,
    safety,
    execution: executionReport,
    validation: validationReport,
    acceptanceCriteria,
    duration,
    usage: usageFrom(execution),
    recordWarnings: [...parts.recordWarnings],
  };
  const overall = decideOverallStatus({
    ticketNeedsClarification: ticket.clarification.required,
    planning,
    safety,
    execution: executionReport,
    validation: validationReport,
    criteria: acceptanceCriteria,
  });
  const report: TicketReport = redactDeep(
    {
      schemaVersion: REPORT_SCHEMA_VERSION,
      reportId: deps.generateId(),
      createdAt: deps.clock.now().toISOString(),
      ...body,
      outstandingIssues: issuesFor(body),
      limitations: limitationsFor(body),
      overall,
      providerClaimsUsedAsEvidence: false,
    },
    deps.env,
  );
  const valid = validateTicketReport(report);
  return valid.ok ? valid : fail('internal_error', 'The reporting service produced an inconsistent report.', valid.error);
}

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
