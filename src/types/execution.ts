/**
 * Execution model: what an execution provider reports, and the structured,
 * reconciled result the execution service returns. Types and tables only.
 */

import type { ImplementationPlan } from './plan.js';
import type { ExecutionSafety } from './safety.js';

/** Version of the execution result JSON shape. Bump on breaking changes. */
export const EXECUTION_SCHEMA_VERSION = 1;

/**
 * Outcome of an execution run, as decided by the execution service (never
 * taken on trust from the provider).
 * - completed: every plan step reported done, and the reported file changes
 *   match the changes observed in the workspace. NOT independently validated.
 * - partially_completed: some steps done, or claims and observations differ.
 * - failed: nothing usable was done, or the run went wrong.
 * - blocked: work could not proceed (unsafe or unavailable workspace, a
 *   missing dependency or capability, a blocker reported by the provider).
 * - cancelled: the caller aborted the run.
 * - needs_clarification: the plan was not ready, so nothing was executed.
 */
export const EXECUTION_STATUSES = [
  'completed',
  'partially_completed',
  'failed',
  'blocked',
  'cancelled',
  'needs_clarification',
] as const;
export type ExecutionStatus = (typeof EXECUTION_STATUSES)[number];

/** What a provider may claim for the run as a whole. */
export const REPORTED_EXECUTION_STATUSES = ['completed', 'partially_completed', 'blocked', 'failed'] as const;
export type ReportedExecutionStatus = (typeof REPORTED_EXECUTION_STATUSES)[number];

/** What a provider may claim for one plan step. */
export const STEP_OUTCOMES = ['completed', 'failed', 'blocked', 'skipped'] as const;
export type StepOutcome = (typeof STEP_OUTCOMES)[number];

export const FILE_CHANGE_KINDS = ['created', 'modified', 'deleted'] as const;
export type FileChangeKind = (typeof FILE_CHANGE_KINDS)[number];

/** Same categories as the Claude Code planner's failures (see Ticket 4). */
export const EXECUTION_FAILURE_KINDS = [
  'unavailable',
  'auth',
  'timeout',
  'cancelled',
  'nonzero_exit',
  'api_error',
  'invalid_output',
  'process_error',
] as const;
export type ExecutionFailureKind = (typeof EXECUTION_FAILURE_KINDS)[number];

export interface StepReport {
  /** A step ID of the plan ("S1"). */
  readonly stepId: string;
  readonly status: StepOutcome;
  readonly notes: string;
}

export interface FileChangeClaim {
  /** Path relative to the workspace, with "/" separators. */
  readonly path: string;
  readonly change: FileChangeKind;
}

/**
 * What an execution provider says it did. Untrusted: the service validates
 * it against the plan and reconciles it with observed workspace changes.
 */
export interface ExecutionReport {
  readonly status: ReportedExecutionStatus;
  readonly summary: string;
  readonly steps: readonly StepReport[];
  readonly filesChanged: readonly FileChangeClaim[];
  /** Anything that stopped the work: missing dependency, prohibited capability, unclear requirement. */
  readonly blockers: readonly string[];
  /**
   * Local stand-ins the provider built or used in place of external systems
   * (CRM, ERP, payment, ...): what each replaces and where it lives. A claim.
   * Absent in reports from providers that do not describe stand-ins.
   */
  readonly standIns?: readonly string[];
}

export const EXECUTION_ERROR_CODES = [
  'workspace_unavailable',
  'workspace_permission',
  'workspace_unsafe',
  'provider_failed',
  'invalid_result',
  'factory_modified',
  'workspace_metadata_modified',
  'safety_blocked',
  'safety_review_required',
  'unexpected_error',
] as const;
export type ExecutionErrorCode = (typeof EXECUTION_ERROR_CODES)[number];

export interface ExecutionErrorDetail {
  readonly code: ExecutionErrorCode;
  readonly message: string;
  readonly retryable: boolean;
  /** For provider_failed: the provider's failure category. */
  readonly kind?: ExecutionFailureKind;
}

/** Files changed in the workspace, as observed by comparing snapshots (not as claimed). */
export interface ObservedFileChanges {
  readonly created: readonly string[];
  readonly modified: readonly string[];
  readonly deleted: readonly string[];
}

/**
 * Usage the execution provider reported for its run (Claude Code's result
 * envelope). Approximate and unverified: the factory records it as reported
 * and never estimates it. Absent when the provider reported nothing.
 */
export interface ExecutionUsage {
  readonly source: 'provider_reported';
  readonly costUsd?: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cacheReadInputTokens?: number;
  readonly cacheCreationInputTokens?: number;
  readonly numTurns?: number;
}

export interface ExecutionResult {
  readonly schemaVersion: typeof EXECUTION_SCHEMA_VERSION;
  /** "E-YYYYMMDD-" followed by 12 hex characters. */
  readonly executionId: string;
  readonly ticketId: string;
  readonly status: ExecutionStatus;
  /** Execution provider name, e.g. "claude-code". */
  readonly provider: string;
  /** Planner provider that produced the executed plan. */
  readonly planGeneratedBy: string;
  readonly startedAt: string;
  readonly completedAt: string;
  /** Canonical workspace path the run was confined to. */
  readonly workspace: string;
  /** The provider's own summary: a claim, not a verified fact. */
  readonly summary?: string;
  /** Plan step IDs, as reconciled by the service. */
  readonly completedSteps: readonly string[];
  readonly failedSteps: readonly string[];
  readonly blockedSteps: readonly string[];
  /** Steps the provider skipped or did not report on. */
  readonly unfinishedSteps: readonly string[];
  /** The provider's per-step claims, as reported. */
  readonly stepReports: readonly StepReport[];
  readonly files: ObservedFileChanges;
  readonly blockers: readonly string[];
  /** Local stand-ins for external systems, as the provider reported them (a claim). Absent when none were reported. */
  readonly standIns?: readonly string[];
  /** Discrepancies, warnings and provider notes, for humans. */
  readonly diagnostics: readonly string[];
  readonly error?: ExecutionErrorDetail;
  /**
   * The Safety Engine's assessment of the ticket and plan, made before the
   * workspace was touched. Absent in results saved before the Safety Engine
   * existed, and when the plan needed clarification (nothing was assessed).
   */
  readonly safety?: ExecutionSafety;
  /** Provider-reported usage and cost of the run, when the provider reported any. */
  readonly usage?: ExecutionUsage;
  /**
   * Always "not_performed" here. A completed execution only means the
   * provider's claims matched observed file changes; whether the code is
   * correct is decided by independent validation (Ticket 6).
   */
  readonly independentValidation: 'not_performed';
}

/** Version of the execution record JSON shape. */
export const EXECUTION_RECORD_SCHEMA_VERSION = 1;

/** One entry of a workspace manifest (same shape as a workspace snapshot entry). */
export type ManifestEntry =
  | { readonly kind: 'file'; readonly size: number; readonly fingerprint: string }
  | { readonly kind: 'symlink'; readonly target: string; readonly resolved: string | null }
  | { readonly kind: 'other' };

/** Fingerprints of every workspace file, keyed by "/"-separated relative path. */
export interface WorkspaceManifest {
  readonly root: string;
  readonly entries: Readonly<Record<string, ManifestEntry>>;
  readonly skippedDirs: readonly string[];
}

/**
 * Saved next to an ExecutionResult (`runs/<executionId>.record.json`) so a
 * later stage can see exactly what was executed: the validated plan, and the
 * workspace as it was right after the run. Written by the factory, never by
 * a provider.
 */
export interface ExecutionRecord {
  readonly schemaVersion: typeof EXECUTION_RECORD_SCHEMA_VERSION;
  readonly executionId: string;
  readonly ticketId: string;
  readonly plan: ImplementationPlan;
  /** Null when the workspace could not be read after the run. */
  readonly workspaceAfter: WorkspaceManifest | null;
}
