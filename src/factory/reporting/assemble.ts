import {
  REPORT_SCHEMA_VERSION,
  type ExecutionResult,
  type ImplementationPlan,
  type ReportSafety,
  type Result,
  type Ticket,
  type TicketReport,
  type ValidationResult,
} from '../../types/index.js';
import { fail, type ReportDeps, type ReportError } from './contracts.js';
import { issuesFor, limitationsFor } from './issues.js';
import { criteriaFrom, executionFrom, planningFrom, redactDeep, usageFrom, validationFrom } from './sections.js';
import { decideOverallStatus } from './status.js';
import { validateTicketReport } from './validation.js';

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
