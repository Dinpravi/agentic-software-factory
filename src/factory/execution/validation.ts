import {
  EXECUTION_ERROR_CODES,
  EXECUTION_FAILURE_KINDS,
  EXECUTION_SCHEMA_VERSION,
  EXECUTION_STATUSES,
  FILE_CHANGE_KINDS,
  REPORTED_EXECUTION_STATUSES,
  SAFETY_DECISIONS,
  SAFETY_POLICY_IDS,
  STEP_OUTCOMES,
  type ExecutionReport,
  type ExecutionResult,
  type ImplementationPlan,
  type Result,
  type ValidationIssue,
} from '../../types/index.js';
import { isTicketId } from '../tickets/id.js';
import { isIsoTimestamp } from '../tickets/validation.js';
import { isExecutionId } from './id.js';

export const MAX_REPORT_TEXT_LENGTH = 20_000;
export const MAX_REPORTED_FILES = 10_000;
export const MAX_BLOCKERS = 100;
const MAX_PATH_LENGTH = 4096;

type Obj = Record<string, unknown>;
type Issues = ValidationIssue[];

function isObject(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function oneOf<T extends string>(table: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (table as readonly string[]).includes(value);
}

function checkKeys(value: Obj, allowed: readonly string[], at: string, issues: Issues): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) issues.push({ path: at === '' ? key : `${at}.${key}`, message: 'is not a known field' });
  }
}

function checkText(value: unknown, at: string, issues: Issues, options: { allowEmpty?: boolean } = {}): void {
  if (typeof value !== 'string' || (!options.allowEmpty && value.trim() === '')) {
    issues.push({ path: at, message: options.allowEmpty ? 'must be a string' : 'must be a non-empty string' });
  } else if (value.length > MAX_REPORT_TEXT_LENGTH) {
    issues.push({ path: at, message: `must be at most ${MAX_REPORT_TEXT_LENGTH} characters` });
  }
}

function checkStringList(value: unknown, at: string, issues: Issues, max: number, each?: (s: string) => boolean): void {
  if (!Array.isArray(value)) {
    issues.push({ path: at, message: 'must be an array' });
    return;
  }
  if (value.length > max) issues.push({ path: at, message: `must have at most ${max} entries` });
  value.forEach((item: unknown, i) => {
    if (typeof item !== 'string' || item.trim() === '' || (each !== undefined && !each(item))) {
      issues.push({ path: `${at}[${i}]`, message: 'is not valid' });
    }
  });
}

/**
 * Validates a provider's completion report against the plan it executed.
 * Step IDs must be the plan's own, each reported at most once.
 */
export function validateExecutionReport(value: unknown, plan: ImplementationPlan): Result<ExecutionReport, readonly ValidationIssue[]> {
  if (!isObject(value)) return { ok: false, error: [{ path: '', message: 'report must be an object' }] };
  const issues: Issues = [];
  checkKeys(value, ['status', 'summary', 'steps', 'filesChanged', 'blockers', 'standIns'], '', issues);
  if (!oneOf(REPORTED_EXECUTION_STATUSES, value.status)) {
    issues.push({ path: 'status', message: `must be one of ${REPORTED_EXECUTION_STATUSES.join(', ')}` });
  }
  checkText(value.summary, 'summary', issues);

  const stepIds = new Set(plan.steps.map((s) => s.id));
  if (!Array.isArray(value.steps)) {
    issues.push({ path: 'steps', message: 'must be an array' });
  } else {
    const seen = new Set<string>();
    value.steps.forEach((step: unknown, i) => {
      const at = `steps[${i}]`;
      if (!isObject(step)) {
        issues.push({ path: at, message: 'must be an object' });
        return;
      }
      checkKeys(step, ['stepId', 'status', 'notes'], at, issues);
      if (typeof step.stepId !== 'string' || !stepIds.has(step.stepId)) {
        issues.push({ path: `${at}.stepId`, message: 'must be a step ID of the plan' });
      } else if (seen.has(step.stepId)) {
        issues.push({ path: `${at}.stepId`, message: `step "${step.stepId}" is reported more than once` });
      } else {
        seen.add(step.stepId);
      }
      if (!oneOf(STEP_OUTCOMES, step.status)) issues.push({ path: `${at}.status`, message: `must be one of ${STEP_OUTCOMES.join(', ')}` });
      checkText(step.notes, `${at}.notes`, issues, { allowEmpty: true });
    });
  }

  if (!Array.isArray(value.filesChanged)) {
    issues.push({ path: 'filesChanged', message: 'must be an array' });
  } else {
    if (value.filesChanged.length > MAX_REPORTED_FILES) issues.push({ path: 'filesChanged', message: `must have at most ${MAX_REPORTED_FILES} entries` });
    value.filesChanged.forEach((file: unknown, i) => {
      const at = `filesChanged[${i}]`;
      if (!isObject(file)) {
        issues.push({ path: at, message: 'must be an object' });
        return;
      }
      checkKeys(file, ['path', 'change'], at, issues);
      if (typeof file.path !== 'string' || file.path.trim() === '' || file.path.length > MAX_PATH_LENGTH || file.path.includes('\0')) {
        issues.push({ path: `${at}.path`, message: 'must be a non-empty path' });
      }
      if (!oneOf(FILE_CHANGE_KINDS, file.change)) issues.push({ path: `${at}.change`, message: `must be one of ${FILE_CHANGE_KINDS.join(', ')}` });
    });
  }
  checkStringList(value.blockers, 'blockers', issues, MAX_BLOCKERS, (s) => s.length <= MAX_REPORT_TEXT_LENGTH);
  if (value.standIns !== undefined) checkStringList(value.standIns, 'standIns', issues, MAX_BLOCKERS, (s) => s.trim() !== '' && s.length <= MAX_REPORT_TEXT_LENGTH);

  return issues.length > 0 ? { ok: false, error: issues } : { ok: true, value: value as unknown as ExecutionReport };
}

const RESULT_KEYS = [
  'schemaVersion', 'executionId', 'ticketId', 'status', 'provider', 'planGeneratedBy', 'startedAt', 'completedAt',
  'workspace', 'summary', 'completedSteps', 'failedSteps', 'blockedSteps', 'unfinishedSteps', 'stepReports', 'files',
  'blockers', 'standIns', 'diagnostics', 'error', 'safety', 'usage', 'independentValidation',
] as const;

const USAGE_KEYS = ['source', 'costUsd', 'inputTokens', 'outputTokens', 'cacheReadInputTokens', 'cacheCreationInputTokens', 'numTurns'] as const;

/** Shape of provider-reported usage (ExecutionUsage). */
function checkUsage(value: unknown, issues: Issues): void {
  if (!isObject(value)) {
    issues.push({ path: 'usage', message: 'must be an object when present' });
    return;
  }
  checkKeys(value, USAGE_KEYS, 'usage', issues);
  if (value.source !== 'provider_reported') issues.push({ path: 'usage.source', message: 'must be "provider_reported"' });
  if (value.costUsd !== undefined && !(typeof value.costUsd === 'number' && Number.isFinite(value.costUsd) && value.costUsd >= 0)) {
    issues.push({ path: 'usage.costUsd', message: 'must be a non-negative number' });
  }
  for (const key of USAGE_KEYS.slice(2)) {
    const n = value[key];
    if (n !== undefined && !(typeof n === 'number' && Number.isInteger(n) && n >= 0)) issues.push({ path: `usage.${key}`, message: 'must be a non-negative integer' });
  }
}

const MAX_SAFETY_FINDINGS = 100;

/** Shape of a recorded safety assessment (ExecutionSafety). */
function checkSafety(value: unknown, issues: Issues): void {
  if (!isObject(value)) {
    issues.push({ path: 'safety', message: 'must be an object when present' });
    return;
  }
  checkKeys(value, ['decision', 'summary', 'findings', 'reviewAccepted'], 'safety', issues);
  if (!oneOf(SAFETY_DECISIONS, value.decision)) issues.push({ path: 'safety.decision', message: `must be one of ${SAFETY_DECISIONS.join(', ')}` });
  checkText(value.summary, 'safety.summary', issues);
  if (typeof value.reviewAccepted !== 'boolean') issues.push({ path: 'safety.reviewAccepted', message: 'must be a boolean' });
  if (value.reviewAccepted === true && value.decision !== 'requires_review') {
    issues.push({ path: 'safety.reviewAccepted', message: 'can only be true for a "requires_review" decision' });
  }
  if (!Array.isArray(value.findings) || value.findings.length > MAX_SAFETY_FINDINGS) {
    issues.push({ path: 'safety.findings', message: `must be an array of at most ${MAX_SAFETY_FINDINGS} findings` });
    return;
  }
  value.findings.forEach((finding: unknown, i: number) => {
    const at = `safety.findings[${i}]`;
    if (!isObject(finding)) {
      issues.push({ path: at, message: 'must be an object' });
      return;
    }
    checkKeys(finding, ['policyId', 'decision', 'reason', 'target', 'action'], at, issues);
    if (!oneOf(SAFETY_POLICY_IDS, finding.policyId)) issues.push({ path: `${at}.policyId`, message: 'must be a known safety policy' });
    if (!oneOf(SAFETY_DECISIONS, finding.decision)) issues.push({ path: `${at}.decision`, message: `must be one of ${SAFETY_DECISIONS.join(', ')}` });
    checkText(finding.reason, `${at}.reason`, issues);
    if (finding.target !== undefined) checkText(finding.target, `${at}.target`, issues);
    if (finding.action !== undefined) checkText(finding.action, `${at}.action`, issues);
  });
}

/** Validates a complete ExecutionResult, for example before printing or storing it. */
export function validateExecutionResult(value: unknown): Result<ExecutionResult, readonly ValidationIssue[]> {
  if (!isObject(value)) return { ok: false, error: [{ path: '', message: 'result must be an object' }] };
  const issues: Issues = [];
  checkKeys(value, RESULT_KEYS, '', issues);
  if (value.schemaVersion !== EXECUTION_SCHEMA_VERSION) issues.push({ path: 'schemaVersion', message: `must be ${EXECUTION_SCHEMA_VERSION}` });
  if (!isExecutionId(value.executionId)) issues.push({ path: 'executionId', message: 'must look like "E-YYYYMMDD-" followed by 12 hex characters' });
  if (!isTicketId(value.ticketId)) issues.push({ path: 'ticketId', message: 'must be a ticket ID' });
  if (!oneOf(EXECUTION_STATUSES, value.status)) issues.push({ path: 'status', message: `must be one of ${EXECUTION_STATUSES.join(', ')}` });
  for (const key of ['provider', 'planGeneratedBy', 'workspace'] as const) checkText(value[key], key, issues);
  if (value.summary !== undefined) checkText(value.summary, 'summary', issues);
  for (const key of ['startedAt', 'completedAt'] as const) {
    if (!isIsoTimestamp(value[key])) issues.push({ path: key, message: 'must be an ISO 8601 UTC timestamp' });
  }
  if (isIsoTimestamp(value.startedAt) && isIsoTimestamp(value.completedAt) && value.completedAt < value.startedAt) {
    issues.push({ path: 'completedAt', message: 'must not be earlier than startedAt' });
  }
  for (const key of ['completedSteps', 'failedSteps', 'blockedSteps', 'unfinishedSteps'] as const) {
    checkStringList(value[key], key, issues, 1000, (s) => /^S[1-9]\d*$/.test(s));
  }
  if (!Array.isArray(value.stepReports)) issues.push({ path: 'stepReports', message: 'must be an array' });
  if (!isObject(value.files)) {
    issues.push({ path: 'files', message: 'must be an object' });
  } else {
    checkKeys(value.files, FILE_CHANGE_KINDS, 'files', issues);
    for (const kind of FILE_CHANGE_KINDS) checkStringList(value.files[kind], `files.${kind}`, issues, Number.MAX_SAFE_INTEGER);
  }
  checkStringList(value.blockers, 'blockers', issues, MAX_BLOCKERS);
  if (value.standIns !== undefined) checkStringList(value.standIns, 'standIns', issues, MAX_BLOCKERS);
  checkStringList(value.diagnostics, 'diagnostics', issues, Number.MAX_SAFE_INTEGER);
  if (value.error !== undefined) {
    if (!isObject(value.error)) {
      issues.push({ path: 'error', message: 'must be an object when present' });
    } else {
      checkKeys(value.error, ['code', 'message', 'retryable', 'kind'], 'error', issues);
      if (!oneOf(EXECUTION_ERROR_CODES, value.error.code)) issues.push({ path: 'error.code', message: `must be one of ${EXECUTION_ERROR_CODES.join(', ')}` });
      checkText(value.error.message, 'error.message', issues);
      if (typeof value.error.retryable !== 'boolean') issues.push({ path: 'error.retryable', message: 'must be a boolean' });
      if (value.error.kind !== undefined && !oneOf(EXECUTION_FAILURE_KINDS, value.error.kind)) {
        issues.push({ path: 'error.kind', message: `must be one of ${EXECUTION_FAILURE_KINDS.join(', ')}` });
      }
    }
  }
  if (value.safety !== undefined) checkSafety(value.safety, issues);
  if (value.usage !== undefined) checkUsage(value.usage, issues);
  if (value.independentValidation !== 'not_performed') issues.push({ path: 'independentValidation', message: 'must be "not_performed"' });

  // Honesty rules: "completed" needs every step completed and an observed change, and no error.
  if (value.status === 'completed') {
    if (value.error !== undefined) issues.push({ path: 'status', message: 'cannot be "completed" with an error' });
    const unfinished = ['failedSteps', 'blockedSteps', 'unfinishedSteps'].some((k) => Array.isArray(value[k]) && (value[k] as unknown[]).length > 0);
    if (unfinished) issues.push({ path: 'status', message: 'cannot be "completed" while steps are unfinished' });
    const files: Obj = isObject(value.files) ? value.files : {};
    const changeCount = FILE_CHANGE_KINDS.reduce((n, kind) => {
      const list = files[kind];
      return n + (Array.isArray(list) ? list.length : 0);
    }, 0);
    if (changeCount === 0) issues.push({ path: 'status', message: 'cannot be "completed" without observed file changes' });
    if (isObject(value.safety) && (value.safety.decision === 'blocked' || (value.safety.decision === 'requires_review' && value.safety.reviewAccepted !== true))) {
      issues.push({ path: 'status', message: 'cannot be "completed" when the safety assessment did not allow execution' });
    }
  }
  return issues.length > 0 ? { ok: false, error: issues } : { ok: true, value: value as unknown as ExecutionResult };
}
