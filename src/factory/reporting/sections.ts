import { redactSecrets } from '../../safety/redact.js';
import type {
  ExecutionResult,
  ImplementationPlan,
  ReportCheck,
  ReportCriterion,
  ReportExecution,
  ReportPlanning,
  ReportUsage,
  ReportValidation,
  ValidationResult,
} from '../../types/index.js';

/** Most entries kept in any list of the report. */
export const MAX_LIST = 200;
const MAX_DIAGNOSTICS = 50;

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

export function planningFrom(plan: ImplementationPlan | undefined, reason: string | undefined): ReportPlanning {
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

export function executionFrom(execution: ExecutionResult | undefined, others: readonly ExecutionResult[], reason: string | undefined, unavailable: boolean): ReportExecution {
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

export function validationFrom(validation: ValidationResult | undefined, others: readonly string[], status: 'not_validated' | 'unavailable', reason: string): ReportValidation {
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

export function criteriaFrom(validation: ValidationResult | undefined, plan: ImplementationPlan | undefined): ReportCriterion[] {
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

export function usageFrom(execution: ExecutionResult | undefined): ReportUsage {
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
