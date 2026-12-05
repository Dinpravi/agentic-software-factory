import type { ClockPort } from '../../adapters/clock.js';
import { defaultSafetyEngine, type SafetyEngine } from '../../safety/engine.js';
import { formatFinding } from '../../safety/policy.js';
import {
  EXECUTION_SCHEMA_VERSION,
  type ExecutionErrorDetail,
  type ExecutionResult,
  type ExecutionSafety,
  type ExecutionStatus,
  type ExecutionUsage,
  type FactoryConfig,
  type ObservedFileChanges,
  type Result,
  type StepReport,
} from '../../types/index.js';
import type { ExecutionError } from './errors.js';
import { validateExecutionInput } from './input-validation.js';
import type { ExecutionPort, ExecutionProviderError, ExecutionProviderOutput } from './port.js';
import { reconcile } from './reconcile.js';
import { validateExecutionReport, validateExecutionResult } from './validation.js';
import { observeWorkspace, prepareWorkspace, type PreparedWorkspace, type WorkspaceDeps } from './workspace.js';

export interface ExecutionDeps extends WorkspaceDeps {
  readonly executor: ExecutionPort;
  readonly clock: ClockPort;
  readonly generateId: () => string;
  /** The Safety Engine; defaults to the central policy. Injected in tests. */
  readonly safety?: SafetyEngine;
}

export interface ExecuteOptions {
  readonly signal?: AbortSignal;
  /**
   * Proceed when the safety assessment is "requires_review": a person has
   * reviewed the findings (factory execute --accept-review). Never
   * overrides "blocked".
   */
  readonly acceptReview?: boolean;
}

/** Everything that can vary between outcomes; the rest is filled in by `finish`. */
interface Outcome {
  readonly status: ExecutionStatus;
  readonly workspace?: string;
  readonly summary?: string;
  readonly completedSteps?: readonly string[];
  readonly failedSteps?: readonly string[];
  readonly blockedSteps?: readonly string[];
  readonly unfinishedSteps?: readonly string[];
  readonly stepReports?: readonly StepReport[];
  readonly files?: ObservedFileChanges;
  readonly blockers?: readonly string[];
  readonly standIns?: readonly string[];
  readonly diagnostics?: readonly string[];
  readonly error?: ExecutionErrorDetail;
}

const NO_CHANGES: ObservedFileChanges = { created: [], modified: [], deleted: [] };

const USAGE_COUNTS = ['inputTokens', 'outputTokens', 'cacheReadInputTokens', 'cacheCreationInputTokens', 'numTurns'] as const;
const MAX_USAGE_COUNT = 1e12;
const MAX_USAGE_COST_USD = 1e6;

/**
 * Keeps only plausible, well-typed usage numbers the provider reported.
 * Nothing is estimated: a missing or implausible value is left out.
 */
export function sanitizeUsage(value: unknown): ExecutionUsage | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  const out: Record<string, number> = {};
  const cost = raw.costUsd;
  if (typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 && cost < MAX_USAGE_COST_USD) out.costUsd = cost;
  for (const key of USAGE_COUNTS) {
    const n = raw[key];
    if (typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < MAX_USAGE_COUNT) out[key] = n;
  }
  return Object.keys(out).length === 0 ? undefined : { source: 'provider_reported', ...out };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Executes a validated plan in the configured workspace:
 *
 * 1. Validates the ticket and plan. A plan that is not "ready" is answered
 *    with `needs_clarification`; nothing runs.
 * 2. Asks the Safety Engine to assess the ticket and plan. "blocked" stops
 *    here; so does "requires_review" unless `acceptReview` is set. Nothing
 *    has touched the workspace at this point.
 * 3. Prepares the workspace: canonical path, separation from the factory,
 *    no escaping symlinks, credential files or secrets, then fingerprints it.
 * 4. Runs the execution provider, confined to that workspace.
 * 5. Fingerprints again and reconciles the provider's report with the
 *    observed changes. Any change to protected factory files, or to the
 *    workspace's git metadata or Claude settings, fails the run.
 *
 * Every runtime outcome is an ExecutionResult with a status. Only invalid
 * input (or a bug) returns an error. A "completed" result is not proof that
 * the code is correct: independent validation is a separate stage.
 */
export async function executePlan(
  input: { readonly ticket: unknown; readonly plan: unknown },
  config: FactoryConfig,
  deps: ExecutionDeps,
  options: ExecuteOptions = {},
): Promise<Result<ExecutionResult, ExecutionError>> {
  const checked = validateExecutionInput(input);
  if (!checked.ok) return checked;
  const { ticket, plan } = checked.value;
  const executionId = deps.generateId();
  const startedAt = deps.clock.now().toISOString();
  let safety: ExecutionSafety | undefined;
  let usage: ExecutionUsage | undefined;
  const safetyNotes: string[] = [];

  const finish = (outcome: Outcome): Result<ExecutionResult, ExecutionError> => {
    const completedAt = deps.clock.now().toISOString();
    const result: ExecutionResult = {
      schemaVersion: EXECUTION_SCHEMA_VERSION,
      executionId,
      ticketId: ticket.id,
      status: outcome.status,
      provider: deps.executor.name,
      planGeneratedBy: plan.generatedBy.provider,
      startedAt,
      completedAt: completedAt < startedAt ? startedAt : completedAt,
      workspace: outcome.workspace ?? config.workspaceDir,
      ...(outcome.summary !== undefined && outcome.summary.trim() !== '' ? { summary: outcome.summary } : {}),
      completedSteps: outcome.completedSteps ?? [],
      failedSteps: outcome.failedSteps ?? [],
      blockedSteps: outcome.blockedSteps ?? [],
      unfinishedSteps: outcome.unfinishedSteps ?? (outcome.status === 'completed' ? [] : plan.steps.map((s) => s.id)),
      stepReports: outcome.stepReports ?? [],
      files: outcome.files ?? NO_CHANGES,
      blockers: outcome.blockers ?? [],
      ...(outcome.standIns !== undefined && outcome.standIns.length > 0 ? { standIns: outcome.standIns } : {}),
      diagnostics: [...safetyNotes, ...(outcome.diagnostics ?? [])],
      ...(outcome.error ? { error: outcome.error } : {}),
      ...(safety !== undefined ? { safety } : {}),
      ...(usage !== undefined ? { usage } : {}),
      independentValidation: 'not_performed',
    };
    const valid = validateExecutionResult(result);
    return valid.ok ? valid : { ok: false, error: { code: 'internal_error', message: 'The execution service produced an invalid result.', issues: valid.error } };
  };

  if (plan.status !== 'ready') {
    return finish({
      status: 'needs_clarification',
      diagnostics: [
        'The plan needs clarification, so nothing was executed.',
        ...plan.clarification.reasons.map((r) => r.message),
        ...plan.unresolvedQuestions.map((q) => `Open question ${q.id}: ${q.question}`),
      ],
    });
  }
  if (options.signal?.aborted) {
    return finish({ status: 'cancelled', diagnostics: ['Cancelled before execution started.'] });
  }

  // Safety gate: before anything touches the workspace.
  try {
    const assessment = (deps.safety ?? defaultSafetyEngine).assessTicket(ticket, plan);
    const reviewAccepted = assessment.decision === 'requires_review' && options.acceptReview === true;
    safety = { ...assessment, reviewAccepted };
    const findings = assessment.findings.map(formatFinding);
    if (assessment.decision === 'blocked') {
      return finish({
        status: 'blocked',
        error: { code: 'safety_blocked', message: `The safety assessment blocked this ticket: ${assessment.summary}`, retryable: false },
        diagnostics: [...findings, 'Nothing was executed.'],
      });
    }
    if (assessment.decision === 'requires_review' && !reviewAccepted) {
      return finish({
        status: 'blocked',
        error: { code: 'safety_review_required', message: `The ticket needs human review before execution: ${assessment.summary}`, retryable: false },
        diagnostics: [...findings, 'Nothing was executed.'],
      });
    }
    if (reviewAccepted) {
      safetyNotes.push(`Safety review accepted explicitly (--accept-review) for ${assessment.findings.length} finding(s):`, ...findings);
    }
  } catch (error) {
    return finish({ status: 'failed', error: { code: 'unexpected_error', message: `The safety assessment failed: ${errorText(error)}`, retryable: false }, diagnostics: ['Nothing was executed.'] });
  }

  let prepared: PreparedWorkspace;
  try {
    const result = prepareWorkspace(config, deps);
    if (!result.ok) return finish({ status: 'blocked', error: result.error, diagnostics: ['Nothing was executed.'] });
    prepared = result.value;
  } catch (error) {
    return finish({ status: 'failed', error: { code: 'unexpected_error', message: `Preparing the workspace failed: ${errorText(error)}`, retryable: false } });
  }

  let provided: Result<ExecutionProviderOutput, ExecutionProviderError> | undefined;
  let thrown: unknown;
  try {
    provided = await deps.executor.execute({
      ticket: structuredClone(ticket),
      plan: structuredClone(plan),
      workspaceDir: prepared.root,
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch (error) {
    thrown = error;
  }

  // Always look at the workspace afterwards: a failed run may still have changed files.
  let observation: ReturnType<typeof observeWorkspace>;
  try {
    observation = observeWorkspace(prepared, deps);
  } catch (error) {
    return finish({
      status: 'failed',
      workspace: prepared.root,
      error: { code: 'unexpected_error', message: `Observing the workspace failed: ${errorText(error)}`, retryable: false },
    });
  }
  const { changes } = observation;
  const anyChange = changes.created.length + changes.modified.length + changes.deleted.length > 0;
  const base = { workspace: prepared.root, files: changes };
  const changedNote = anyChange ? ['The workspace was changed before the run ended; review the listed files.'] : [];

  // Safety checks override whatever the provider says.
  if (observation.factoryChanges.length > 0) {
    return finish({
      ...base,
      status: 'failed',
      error: { code: 'factory_modified', message: `Protected factory files changed during execution: ${observation.factoryChanges.slice(0, 10).join(', ')}.`, retryable: false },
      diagnostics: ['Factory files must never change during execution. Inspect them (git status) before continuing.'],
    });
  }
  if (observation.metadataChanges.length > 0) {
    return finish({
      ...base,
      status: 'failed',
      error: { code: 'workspace_metadata_modified', message: `Protected workspace metadata changed during execution: ${observation.metadataChanges.slice(0, 10).join(', ')}.`, retryable: false },
      diagnostics: ["The workspace's git metadata and Claude settings must never change during execution. Inspect them before continuing."],
    });
  }
  if (observation.problem) return finish({ ...base, status: 'failed', error: observation.problem });
  const symlinkNotes = observation.escapingSymlinks.length > 0
    ? [`Symbolic links pointing outside the workspace appeared: ${observation.escapingSymlinks.join(', ')}.`]
    : [];

  if (thrown !== undefined) {
    return finish({
      ...base,
      status: 'failed',
      error: { code: 'unexpected_error', message: `The execution provider threw an error: ${errorText(thrown)}`, retryable: false },
      diagnostics: [...changedNote, ...symlinkNotes],
    });
  }
  if (provided === undefined || !provided.ok) {
    const failure: ExecutionProviderError = provided?.ok === false ? provided.error : { kind: 'process_error', message: 'The execution provider returned nothing.', retryable: false };
    return finish({
      ...base,
      status: failure.kind === 'cancelled' ? 'cancelled' : 'failed',
      error: { code: 'provider_failed', kind: failure.kind, message: failure.message, retryable: failure.retryable },
      diagnostics: [...changedNote, ...symlinkNotes],
    });
  }

  usage = sanitizeUsage(provided.value.usage);
  const notes = Array.isArray(provided.value.notes) ? provided.value.notes.filter((n): n is string => typeof n === 'string' && n.trim() !== '') : [];
  let report: unknown;
  try {
    report = structuredClone(provided.value.report);
  } catch {
    report = undefined;
  }
  const validReport = validateExecutionReport(report, plan);
  if (!validReport.ok) {
    return finish({
      ...base,
      status: 'failed',
      error: {
        code: 'invalid_result',
        message: `The provider's completion report is invalid: ${validReport.error.slice(0, 5).map((i) => `${i.path || '(root)'} ${i.message}`).join('; ')}.`,
        retryable: true,
      },
      diagnostics: [...changedNote, ...symlinkNotes, ...notes],
    });
  }

  const outcome = reconcile(plan, validReport.value, changes, prepared.root);
  const escaped = symlinkNotes.length > 0;
  return finish({
    ...base,
    status: escaped ? 'failed' : outcome.status,
    summary: validReport.value.summary,
    completedSteps: outcome.completedSteps,
    failedSteps: outcome.failedSteps,
    blockedSteps: outcome.blockedSteps,
    unfinishedSteps: outcome.unfinishedSteps,
    stepReports: validReport.value.steps,
    blockers: validReport.value.blockers,
    ...(validReport.value.standIns !== undefined ? { standIns: validReport.value.standIns } : {}),
    diagnostics: [...outcome.diagnostics, ...symlinkNotes, ...notes],
    ...(escaped
      ? { error: { code: 'workspace_unsafe' as const, message: 'The run left symbolic links pointing outside the workspace.', retryable: false } }
      : {}),
  });
}
