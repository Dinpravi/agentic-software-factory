import {
  CRITERION_STATUSES,
  EVIDENCE_BASES,
  VALIDATION_CHECK_STATUSES,
  VALIDATION_ERROR_CODES,
  VALIDATION_SCHEMA_VERSION,
  VALIDATION_STATUSES,
  type AcceptanceCriterionResult,
  type Result,
  type ValidationCheck,
  type ValidationIssue,
  type ValidationResult,
  type ValidationStatus,
} from '../../types/index.js';
import { isExecutionId } from '../execution/id.js';
import { isTicketId } from '../tickets/id.js';
import { isIsoTimestamp } from '../tickets/validation.js';
import { isValidationId } from './id.js';

/**
 * The overall status of a validation that ran to the end, from its checks
 * and acceptance criteria only.
 */
export function decideStatus(checks: readonly ValidationCheck[], criteria: readonly AcceptanceCriterionResult[]): ValidationStatus {
  if (checks.some((c) => c.status === 'failed') || criteria.some((c) => c.status === 'failed')) return 'failed';
  const passed = criteria.filter((c) => c.status === 'passed').length;
  if (criteria.length > 0 && passed === criteria.length) return 'passed';
  if (passed > 0) return 'partially_passed';
  return 'not_verifiable';
}

const RESULT_KEYS = [
  'schemaVersion', 'validationId', 'ticketId', 'executionId', 'status', 'startedAt', 'completedAt', 'workspace', 'checks',
  'checksPassed', 'checksFailed', 'checksSkipped', 'files', 'testPolicy', 'tests', 'acceptanceCriteria', 'warnings', 'errors', 'evidence',
] as const;

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStringList = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === 'string');
const oneOf = (list: readonly string[], v: unknown): boolean => typeof v === 'string' && list.includes(v);

/**
 * Checks a validation result's shape and its honesty rules:
 * - "passed" needs no failed check, no error, and every acceptance
 *   criterion passed with evidence.
 * - a passed criterion always lists evidence;
 * - the provider's claims are never marked as used;
 * - the check ID lists match the checks.
 */
export function validateValidationResult(value: unknown): Result<ValidationResult, readonly ValidationIssue[]> {
  if (!isObject(value)) return { ok: false, error: [{ path: '', message: 'must be an object' }] };
  const issues: ValidationIssue[] = [];
  const add = (path: string, message: string) => issues.push({ path, message });
  for (const key of Object.keys(value)) if (!(RESULT_KEYS as readonly string[]).includes(key)) add(key, 'is not a known field');
  for (const key of RESULT_KEYS) if (!(key in value)) add(key, 'is required');

  if (value.schemaVersion !== VALIDATION_SCHEMA_VERSION) add('schemaVersion', `must be ${VALIDATION_SCHEMA_VERSION}`);
  if (!isValidationId(value.validationId)) add('validationId', 'must be a validation ID');
  if (!isTicketId(value.ticketId)) add('ticketId', 'must be a ticket ID');
  if (!isExecutionId(value.executionId)) add('executionId', 'must be an execution ID');
  if (!oneOf(VALIDATION_STATUSES, value.status)) add('status', `must be one of ${VALIDATION_STATUSES.join(', ')}`);
  if (!isIsoTimestamp(value.startedAt)) add('startedAt', 'must be an ISO timestamp');
  if (!isIsoTimestamp(value.completedAt)) add('completedAt', 'must be an ISO timestamp');
  if (typeof value.workspace !== 'string' || value.workspace === '') add('workspace', 'must be a path');

  const checks = Array.isArray(value.checks) ? value.checks : [];
  if (!Array.isArray(value.checks)) add('checks', 'must be a list');
  const ids = new Set<string>();
  checks.forEach((c: unknown, i) => {
    if (!isObject(c) || typeof c.id !== 'string' || typeof c.message !== 'string' || !oneOf(VALIDATION_CHECK_STATUSES, c.status) || !oneOf(EVIDENCE_BASES, c.basis)) {
      add(`checks[${i}]`, 'is not a valid check');
      return;
    }
    if (ids.has(c.id)) add(`checks[${i}].id`, `duplicates ${c.id}`);
    ids.add(c.id);
    if (c.basis === 'tested' && c.category !== 'test' && c.category !== 'acceptance') add(`checks[${i}].basis`, 'only test and acceptance checks can be "tested"');
  });
  const idsWith = (status: string) => checks.filter((c: unknown) => isObject(c) && c.status === status).map((c) => (c as Obj).id);
  for (const [key, status] of [['checksPassed', 'passed'], ['checksFailed', 'failed'], ['checksSkipped', 'skipped']] as const) {
    if (!isStringList(value[key]) || JSON.stringify(value[key]) !== JSON.stringify(idsWith(status))) add(key, `must list the IDs of the ${status} checks, in order`);
  }

  const criteria = Array.isArray(value.acceptanceCriteria) ? value.acceptanceCriteria : [];
  if (!Array.isArray(value.acceptanceCriteria)) add('acceptanceCriteria', 'must be a list');
  criteria.forEach((c: unknown, i) => {
    if (!isObject(c) || typeof c.id !== 'string' || typeof c.reason !== 'string' || !oneOf(CRITERION_STATUSES, c.status) || !isStringList(c.evidence)) {
      add(`acceptanceCriteria[${i}]`, 'is not a valid criterion result');
      return;
    }
    if (c.status === 'passed' && c.evidence.length === 0) add(`acceptanceCriteria[${i}].evidence`, 'a passed criterion needs evidence');
  });

  for (const key of ['files', 'tests', 'errors'] as const) if (!Array.isArray(value[key])) add(key, 'must be a list');
  if (!isStringList(value.warnings)) add('warnings', 'must be a list of strings');
  const errors = Array.isArray(value.errors) ? value.errors : [];
  errors.forEach((e: unknown, i) => {
    if (!isObject(e) || !oneOf(VALIDATION_ERROR_CODES, e.code) || typeof e.message !== 'string') add(`errors[${i}]`, 'is not a valid error');
  });
  if (!isObject(value.testPolicy) || !oneOf(['enabled', 'disabled'], value.testPolicy.execution) || !isStringList(value.testPolicy.notes)) {
    add('testPolicy', 'must give execution (enabled/disabled) and notes');
  }
  if (!isObject(value.evidence) || value.evidence.providerClaimsUsed !== false) add('evidence.providerClaimsUsed', 'must be false');

  if (value.status === 'passed') {
    if (idsWith('failed').length > 0) add('status', '"passed" with failed checks');
    if (errors.length > 0) add('status', '"passed" with errors');
    if (criteria.length === 0 || criteria.some((c: unknown) => !isObject(c) || c.status !== 'passed')) add('status', '"passed" needs every acceptance criterion passed');
  }
  if (issues.length > 0) return { ok: false, error: issues };
  return { ok: true, value: value as unknown as ValidationResult };
}
