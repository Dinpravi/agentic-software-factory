/**
 * Ticket report model: one structured summary of a ticket's lifecycle
 * (ticket, plan, safety, execution, validation). Types and tables only.
 *
 * Every field comes from a stored, validated record. Anything that was not
 * recorded is said to be so ("unavailable", "not_recorded", null) instead of
 * being filled in.
 */
import type { ExecutionStatus } from './execution.js';
import type { SafetyDecision, SafetyFinding } from './safety.js';
import type { ValidationStatus } from './validation.js';

export const REPORT_SCHEMA_VERSION = 1;

/** Overall statuses of a ticket report, decided by `decideOverallStatus`. */
export const OVERALL_STATUSES = [
  'completed',
  'partially_completed',
  'failed',
  'blocked',
  'needs_clarification',
  'not_verifiable',
] as const;
export type OverallStatus = (typeof OVERALL_STATUSES)[number];

export const REPORT_FORMATS = ['markdown', 'json'] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];

export interface ReportTicket {
  readonly id: string;
  readonly title: string;
  /** The original description, redacted. */
  readonly description: string;
  readonly status: string;
  readonly createdAt: string;
  readonly requirements: readonly { readonly id: string; readonly text: string }[];
  readonly needsClarification: boolean;
}

export interface ReportPlanning {
  /** The executed plan's status, or "unavailable" when no execution record holds it. */
  readonly status: 'ready' | 'needs_clarification' | 'unavailable';
  /** Where the plan came from: the execution record, or nowhere. */
  readonly source: 'execution_record' | 'unavailable';
  readonly generatedBy?: { readonly provider: string; readonly method: string };
  readonly generatedAt?: string;
  readonly summary?: string;
  readonly stepCount?: number;
  readonly acceptanceCriterionCount?: number;
  /** Why the plan is unavailable, when it is. */
  readonly reason?: string;
}

export interface ReportFiles {
  readonly created: readonly string[];
  readonly modified: readonly string[];
  readonly deleted: readonly string[];
}

export interface ReportExecutionSummary {
  readonly executionId: string;
  readonly status: ExecutionStatus;
  readonly completedAt: string;
}

export interface ReportExecution {
  /** The original execution status, or "not_executed"/"unavailable". */
  readonly status: ExecutionStatus | 'not_executed' | 'unavailable';
  readonly executionId: string | null;
  readonly provider?: string;
  readonly startedAt?: string;
  readonly completedAt?: string;
  readonly durationMs: number | null;
  /** Observed file changes (not the provider's claims). */
  readonly files: ReportFiles;
  readonly completedSteps: readonly string[];
  readonly unfinishedSteps: readonly string[];
  readonly failedSteps: readonly string[];
  readonly blockedSteps: readonly string[];
  /** The provider's own summary: a claim, never evidence. */
  readonly providerSummary?: string;
  /** Local stand-ins for external systems, as the provider reported them: claims, never evidence. */
  readonly standIns?: readonly string[];
  readonly error?: { readonly code: string; readonly message: string };
  readonly diagnostics: readonly string[];
  /** Other executions of the ticket, newest first (not covered by this report). */
  readonly otherExecutions: readonly ReportExecutionSummary[];
  readonly reason?: string;
}

export interface ReportCheck {
  readonly id: string;
  readonly message: string;
  /** tested / static / not_tested / not_supported */
  readonly basis: string;
}

export interface ReportValidation {
  /** The original validation status, or "not_validated"/"unavailable". */
  readonly status: ValidationStatus | 'not_validated' | 'unavailable';
  readonly validationId: string | null;
  readonly startedAt?: string;
  readonly completedAt?: string;
  readonly durationMs: number | null;
  readonly testExecution?: 'enabled' | 'disabled';
  readonly checksPassed: readonly ReportCheck[];
  readonly checksFailed: readonly ReportCheck[];
  /** Checks that were skipped: not verified. */
  readonly checksSkipped: readonly ReportCheck[];
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
  /** Other validations of the same execution, newest first. */
  readonly otherValidations: readonly string[];
  readonly reason?: string;
}

export interface ReportSafety {
  readonly decision: SafetyDecision | 'not_recorded';
  /**
   * "execution": the decision recorded when the ticket was executed.
   * "assessed_now": no decision was recorded (or nothing was executed); the
   * central Safety Engine assessed the ticket (and plan) for this report.
   */
  readonly source: 'execution' | 'assessed_now';
  readonly reviewAccepted: boolean;
  readonly summary: string;
  readonly findings: readonly SafetyFinding[];
}

export interface ReportCriterion {
  readonly id: string;
  readonly description: string;
  /** Only "passed" with test evidence from independent validation; otherwise failed or unverified. */
  readonly status: 'passed' | 'failed' | 'unverified';
  readonly evidence: readonly string[];
  readonly reason: string;
}

export interface ReportUsage {
  /** Provider-reported usage of the execution, or "not_recorded". Never estimated. */
  readonly execution:
    | {
        readonly status: 'provider_reported';
        readonly costUsd: number | null;
        readonly inputTokens: number | null;
        readonly outputTokens: number | null;
        readonly cacheReadInputTokens: number | null;
        readonly cacheCreationInputTokens: number | null;
        readonly numTurns: number | null;
      }
    | { readonly status: 'not_recorded' };
  /** Planning usage is not recorded by the factory. */
  readonly planning: { readonly status: 'not_recorded' };
  /** Validation runs locally (no model calls), so it has no provider cost. */
  readonly validation: { readonly status: 'not_applicable' };
}

export interface ReportDuration {
  readonly executionMs: number | null;
  readonly validationMs: number | null;
  /** Sum of the recorded durations above; null when neither was recorded. */
  readonly recordedTotalMs: number | null;
}

export interface ReportOverall {
  readonly status: OverallStatus;
  /** The precedence rule that decided the status, e.g. "R4 execution failed". */
  readonly rule: string;
  readonly reason: string;
}

export interface TicketReport {
  readonly schemaVersion: typeof REPORT_SCHEMA_VERSION;
  /** "RPT-YYYYMMDD-" followed by 12 hex characters. */
  readonly reportId: string;
  readonly ticketId: string;
  readonly createdAt: string;
  readonly ticket: ReportTicket;
  readonly planning: ReportPlanning;
  readonly safety: ReportSafety;
  readonly execution: ReportExecution;
  readonly validation: ReportValidation;
  readonly acceptanceCriteria: readonly ReportCriterion[];
  readonly duration: ReportDuration;
  readonly usage: ReportUsage;
  /** Things that need attention, most important first. */
  readonly outstandingIssues: readonly string[];
  /** What this report cannot tell, stated plainly. */
  readonly limitations: readonly string[];
  /** Records that could not be used (missing, corrupt, mismatched). */
  readonly recordWarnings: readonly string[];
  readonly overall: ReportOverall;
  /** Always false: the execution provider's claims are never evidence. */
  readonly providerClaimsUsedAsEvidence: false;
}
