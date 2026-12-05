/**
 * Validation model: the structured, evidence-based result of independently
 * validating what an execution left in the workspace. Types and tables only.
 */

/** Version of the validation result JSON shape. */
export const VALIDATION_SCHEMA_VERSION = 1;

/**
 * Overall outcome, decided only from evidence the validator gathered itself.
 * - passed: no check failed, and every acceptance criterion passed an
 *   executed test.
 * - partially_passed: no check failed; some criteria passed, others are
 *   unverified.
 * - not_verifiable: no check failed, but no criterion could be verified
 *   (for example, tests were not run or none map to the criteria).
 * - failed: at least one check failed (missing or malformed file, syntax
 *   error, failing test, unsafe workspace, ...).
 * - blocked: validation could not run (no execution, unusable workspace,
 *   nothing was executed).
 * - cancelled: the caller aborted validation.
 */
export const VALIDATION_STATUSES = ['passed', 'partially_passed', 'not_verifiable', 'failed', 'blocked', 'cancelled'] as const;
export type ValidationStatus = (typeof VALIDATION_STATUSES)[number];

export const CHECK_CATEGORIES = ['workspace', 'file', 'syntax', 'test', 'acceptance'] as const;
export type CheckCategory = (typeof CHECK_CATEGORIES)[number];

export const VALIDATION_CHECK_STATUSES = ['passed', 'failed', 'skipped'] as const;
export type ValidationCheckStatus = (typeof VALIDATION_CHECK_STATUSES)[number];

/**
 * How a check reached its verdict.
 * - tested: code was actually run (a test file under the test policy).
 * - static: files were read and inspected (parsed, compared), not run.
 * - not_tested: a check that could apply was not performed (policy, limits).
 * - not_supported: the validator has no check for this kind of file.
 */
export const EVIDENCE_BASES = ['tested', 'static', 'not_tested', 'not_supported'] as const;
export type EvidenceBasis = (typeof EVIDENCE_BASES)[number];

export interface ValidationCheck {
  /** Unique within a result, e.g. "syntax:src/app.js". */
  readonly id: string;
  readonly category: CheckCategory;
  readonly status: ValidationCheckStatus;
  readonly basis: EvidenceBasis;
  /** Workspace-relative path the check is about, if any. */
  readonly target?: string;
  readonly message: string;
}

export const FILE_LANGUAGES = ['javascript', 'typescript', 'json', 'html', 'text', 'binary', 'other'] as const;
export type FileLanguage = (typeof FILE_LANGUAGES)[number];

export const SYNTAX_VERDICTS = ['valid', 'invalid', 'not_checked', 'not_supported', 'not_applicable'] as const;
export type SyntaxVerdict = (typeof SYNTAX_VERDICTS)[number];

export interface FileInspection {
  readonly path: string;
  /** How the execution changed it (as observed by the factory, not as claimed). */
  readonly change: 'created' | 'modified' | 'deleted';
  readonly language: FileLanguage;
  readonly size?: number;
  /** ok: present and readable as expected; problem: a file check failed; not_inspected: skipped. */
  readonly status: 'ok' | 'problem' | 'not_inspected';
  readonly syntax: SyntaxVerdict;
}

export interface TestCaseResult {
  readonly name: string;
  readonly passed: boolean;
}

export const TEST_FILE_STATUSES = ['passed', 'failed', 'timeout', 'error', 'cancelled', 'not_run'] as const;
export type TestFileStatus = (typeof TEST_FILE_STATUSES)[number];

/**
 * Why a test file was run, which decides what its results may prove.
 * - current_execution: the selected execution created or modified the file
 *   (as observed by the factory's own snapshots). Its executed test cases
 *   are acceptance-criteria evidence for this ticket.
 * - regression: any other test file in the workspace (earlier tickets,
 *   pre-existing tests). It still runs under the test policy, and a failure
 *   still fails validation, but it never counts as acceptance-criteria
 *   evidence, even when its test names cite matching IDs such as "AC1".
 */
export const TEST_FILE_SCOPES = ['current_execution', 'regression'] as const;
export type TestFileScope = (typeof TEST_FILE_SCOPES)[number];

export interface TestFileResult {
  /** Workspace-relative test file. */
  readonly file: string;
  /**
   * Set on every result the validator produces. Absent only in reports saved
   * before scoping existed; a result without a scope is never evidence.
   */
  readonly scope?: TestFileScope;
  readonly status: TestFileStatus;
  /** Why it was not run, or what went wrong. */
  readonly reason?: string;
  /** The command that was run, for the record (executable and arguments). */
  readonly command?: readonly string[];
  readonly exitCode?: number | null;
  readonly signal?: string | null;
  readonly durationMs?: number;
  /** Individual test cases parsed from the TAP output. */
  readonly cases: readonly TestCaseResult[];
  /** Short, redacted excerpt of the output. */
  readonly outputExcerpt?: string;
}

export const CRITERION_STATUSES = ['passed', 'failed', 'unverified'] as const;
export type CriterionStatus = (typeof CRITERION_STATUSES)[number];

export interface AcceptanceCriterionResult {
  readonly id: string;
  readonly description: string;
  readonly status: CriterionStatus;
  /** Independent evidence only (test outcomes); never the provider's statements. */
  readonly evidence: readonly string[];
  readonly reason: string;
}

export const VALIDATION_ERROR_CODES = [
  'workspace_unavailable',
  'workspace_permission',
  'workspace_unsafe',
  'workspace_mismatch',
  'nothing_executed',
  'record_missing',
  'workspace_modified',
  'cancelled',
  'unexpected_error',
] as const;
export type ValidationErrorCode = (typeof VALIDATION_ERROR_CODES)[number];

export interface ValidationErrorDetail {
  readonly code: ValidationErrorCode;
  readonly message: string;
}

export interface TestPolicySummary {
  /** Whether running test code was allowed for this validation (`--run-tests`). */
  readonly execution: 'enabled' | 'disabled';
  /** How tests are run, and what isolation is (and is not) in place. */
  readonly notes: readonly string[];
}

/** What the verdict rests on. */
export interface ValidationEvidence {
  /** Always false: the execution provider's report and summary are never evidence. */
  readonly providerClaimsUsed: false;
  /** Number of checks per basis. */
  readonly basis: Readonly<Record<EvidenceBasis, number>>;
  readonly notes: readonly string[];
}

export interface ValidationResult {
  readonly schemaVersion: typeof VALIDATION_SCHEMA_VERSION;
  /** "V-YYYYMMDD-" followed by 12 hex characters. */
  readonly validationId: string;
  readonly ticketId: string;
  readonly executionId: string;
  readonly status: ValidationStatus;
  readonly startedAt: string;
  readonly completedAt: string;
  /** Canonical workspace that was validated. */
  readonly workspace: string;
  readonly checks: readonly ValidationCheck[];
  /** Check IDs by status. */
  readonly checksPassed: readonly string[];
  readonly checksFailed: readonly string[];
  readonly checksSkipped: readonly string[];
  readonly files: readonly FileInspection[];
  readonly testPolicy: TestPolicySummary;
  readonly tests: readonly TestFileResult[];
  readonly acceptanceCriteria: readonly AcceptanceCriterionResult[];
  readonly warnings: readonly string[];
  readonly errors: readonly ValidationErrorDetail[];
  readonly evidence: ValidationEvidence;
}

/** Validation settings. */
export interface ValidationConfig {
  /** Time limit for one test file. */
  readonly testTimeoutMs: number;
}
