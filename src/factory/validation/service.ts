import {
  VALIDATION_SCHEMA_VERSION,
  type AcceptanceCriterionResult,
  type EvidenceBasis,
  type FactoryConfig,
  type FileInspection,
  type ImplementationPlan,
  type Result,
  type TestFileResult,
  type ValidationCheck,
  type ValidationErrorDetail,
  type ValidationResult,
  type ValidationStatus,
} from '../../types/index.js';
import { manifestToSnapshot } from '../execution/record.js';
import { observeWorkspace, prepareWorkspace, type PreparedWorkspace } from '../execution/workspace.js';
import { assessAcceptanceCriteria, evidenceDeclarationWarnings, regressionIdWarnings } from './acceptance.js';
import { Cancelled, errorText, type ValidateOptions, type ValidationDeps } from './context.js';
import type { ValidationError } from './errors.js';
import { validateValidationInput } from './input-validation.js';
import { inspectFiles } from './inspect-files.js';
import { decideStatus, validateValidationResult } from './result.js';
import { validateTests } from './run-tests.js';
import { checkSinceExecution, checkUnexpectedFiles } from './workspace-checks.js';

export { VALIDATION_LIMITS, type ValidateOptions, type ValidationDeps } from './context.js';

const NOTHING_RUN: readonly TestFileResult[] = [];

const POLICY_NOTES = [
  'Project scripts (package.json "test", lifecycle scripts) are inspected but never executed; npm and shells are never used.',
  'A test file runs only if it is JavaScript and static screening of it and its relative imports finds only allowed Node.js built-ins, no packages, no network/process/eval use, and no imports outside the workspace.',
  'Screening is a heuristic that refuses what it does not understand; it is not a sandbox.',
];

function countBases(checks: readonly ValidationCheck[]): Record<EvidenceBasis, number> {
  const counts: Record<EvidenceBasis, number> = { tested: 0, static: 0, not_tested: 0, not_supported: 0 };
  for (const c of checks) counts[c.basis]++;
  return counts;
}

function unverifiedAll(plan: ImplementationPlan, reason: string): AcceptanceCriterionResult[] {
  return plan.acceptanceCriteria.map((c) => ({ id: c.id, description: c.description, status: 'unverified' as const, evidence: [], reason }));
}

/**
 * Independently validates what an execution left in the workspace.
 *
 * Nothing the execution provider said is used as evidence: not its status,
 * summary, step reports or file claims. File changes come from the factory's
 * own snapshots (the ExecutionResult's observed changes and the record's
 * post-execution manifest), and every verdict comes from reading, parsing or
 * (under the test policy) running the workspace's files:
 *
 * 1. Preconditions: something was executed, the workspace passes the same
 *    isolation checks as execution (canonical path, no escaping symlinks, no
 *    credential files), and it is the workspace the execution used.
 * 2. Integrity: changes since the execution, unexpected non-regular files.
 * 3. Files: expected files exist, are readable, non-empty, not obviously
 *    malformed; deleted files are absent.
 * 4. Syntax: JSON and HTML in-process; JavaScript and TypeScript through
 *    the SyntaxCheckerPort; other languages reported as not supported.
 * 5. Tests: discovered and screened; run only with `runTests` and only if
 *    the policy allows, through the TestRunnerPort.
 * 6. Acceptance criteria: passed/failed only from executed tests that
 *    declare them explicitly for this ticket ("[evidence <ticket-id> AC1]"
 *    in the test name), in test files this execution created or modified;
 *    otherwise unverified. Other test files are regression checks: they run under the
 *    same policy and their failures fail validation, but they are never
 *    evidence for a criterion (criterion IDs repeat across tickets).
 * 7. The workspace and the factory are fingerprinted again to prove that
 *    validation changed nothing.
 */
export async function validateExecution(
  input: { readonly ticket: unknown; readonly execution: unknown; readonly record: unknown },
  config: FactoryConfig,
  deps: ValidationDeps,
  options: ValidateOptions,
): Promise<Result<ValidationResult, ValidationError>> {
  const checked = validateValidationInput(input);
  if (!checked.ok) return checked;
  const { ticket, execution, record } = checked.value;
  const plan = record.plan;
  const runTests = options.runTests === true;
  const validationId = deps.generateId();
  const startedAt = deps.clock.now().toISOString();

  const checks: ValidationCheck[] = [];
  const files: FileInspection[] = [];
  const warnings: string[] = [];
  const errors: ValidationErrorDetail[] = [];
  let tests: readonly TestFileResult[] = NOTHING_RUN;
  let workspace = execution.workspace;
  const add = (check: ValidationCheck) => checks.push(check);
  const isAborted = () => options.signal?.aborted === true;
  const ensureNotAborted = () => {
    if (isAborted()) throw new Cancelled();
  };

  const finish = (status: ValidationStatus, criteria: readonly AcceptanceCriterionResult[], extraNotes: readonly string[] = []): Result<ValidationResult, ValidationError> => {
    const completedAt = deps.clock.now().toISOString();
    const result: ValidationResult = {
      schemaVersion: VALIDATION_SCHEMA_VERSION,
      validationId,
      ticketId: ticket.id,
      executionId: execution.executionId,
      status,
      startedAt,
      completedAt: completedAt < startedAt ? startedAt : completedAt,
      workspace,
      checks,
      checksPassed: checks.filter((c) => c.status === 'passed').map((c) => c.id),
      checksFailed: checks.filter((c) => c.status === 'failed').map((c) => c.id),
      checksSkipped: checks.filter((c) => c.status === 'skipped').map((c) => c.id),
      files,
      testPolicy: {
        execution: runTests ? 'enabled' : 'disabled',
        notes: [...POLICY_NOTES, ...(runTests ? deps.tests.isolationNotes : ['Test execution was not enabled for this validation (use --run-tests).'])],
      },
      tests,
      acceptanceCriteria: criteria,
      warnings,
      errors,
      evidence: {
        providerClaimsUsed: false,
        basis: countBases(checks),
        notes: [
          "The execution provider's status, summary, step reports and file claims were not used as evidence.",
          "File changes come from the factory's own workspace snapshots.",
          'Acceptance-criteria evidence comes only from test files this execution created or modified; other test files are regression checks.',
          'A test counts for a criterion only through an explicit evidence declaration for this ticket in its name; criterion IDs alone are not evidence.',
          ...extraNotes,
        ],
      },
    };
    const valid = validateValidationResult(result);
    return valid.ok ? valid : { ok: false, error: { code: 'internal_error', message: 'The validation service produced an invalid result.', issues: valid.error } };
  };
  const stop = (status: 'blocked' | 'failed' | 'cancelled', error: ValidationErrorDetail) => {
    errors.push(error);
    return finish(status, unverifiedAll(plan, `Validation did not reach the acceptance criteria: ${error.message}`));
  };

  if (isAborted()) return stop('cancelled', { code: 'cancelled', message: 'Validation was cancelled before it started.' });

  // 1. Preconditions.
  const changed = execution.files.created.length + execution.files.modified.length + execution.files.deleted.length;
  if (execution.status === 'needs_clarification' || changed === 0) {
    return stop('blocked', {
      code: 'nothing_executed',
      message: `Execution ${execution.executionId} (${execution.status}) changed no files, so there is nothing to validate.`,
    });
  }

  let prepared: PreparedWorkspace;
  try {
    const result = prepareWorkspace(config, deps);
    if (!result.ok) {
      const { code, message } = result.error;
      if (code === 'workspace_unsafe') {
        add({ id: 'workspace.safety', category: 'workspace', status: 'failed', basis: 'static', message });
        return stop('failed', { code: 'workspace_unsafe', message });
      }
      return stop('blocked', { code: code === 'workspace_permission' ? 'workspace_permission' : 'workspace_unavailable', message });
    }
    prepared = result.value;
  } catch (error) {
    return stop('blocked', { code: 'unexpected_error', message: `Inspecting the workspace failed: ${errorText(error)}` });
  }
  workspace = prepared.root;
  const root = prepared.root;
  if (root !== execution.workspace || (record.workspaceAfter !== null && record.workspaceAfter.root !== root)) {
    return stop('blocked', {
      code: 'workspace_mismatch',
      message: `Execution ${execution.executionId} ran in ${execution.workspace}, but the configured workspace is ${root}. Set FACTORY_WORKSPACE_DIR to the execution's workspace.`,
    });
  }

  try {
    // 2. Workspace integrity.
    add({ id: 'workspace.accessible', category: 'workspace', status: 'passed', basis: 'static', message: `${root} exists and is an accessible directory.` });
    add({ id: 'workspace.isolation', category: 'workspace', status: 'passed', basis: 'static', message: 'The workspace is separate from the factory source and its tickets and runs directories (canonical paths).' });
    add({ id: 'workspace.symlinks', category: 'workspace', status: 'passed', basis: 'static', message: 'No symbolic link points outside the workspace.' });
    add({ id: 'workspace.credentials', category: 'workspace', status: 'passed', basis: 'static', message: deps.reader !== undefined ? 'No credential files (.env, keys, .ssh/, ...) and no recognisable secrets in file contents are present.' : 'No credential files (.env, keys, .ssh/, ...) are present.' });
    checkSinceExecution(prepared.before, record.workspaceAfter === null ? null : manifestToSnapshot(record.workspaceAfter), add);
    checkUnexpectedFiles(execution.files.created, prepared.before, add, warnings);

    // 3 and 4. Files and syntax.
    const contents = new Map<string, string | null>();
    await inspectFiles(execution.files, prepared.before, root, deps, add, files, contents, warnings, ensureNotAborted, options.signal);

    // 5. Tests.
    tests = await validateTests(prepared.before, { changes: execution.files, manifest: record.workspaceAfter }, root, deps, contents, add, warnings, runTests, options, ensureNotAborted);
  } catch (error) {
    if (error instanceof Cancelled || isAborted()) {
      return stop('cancelled', { code: 'cancelled', message: 'Validation was cancelled; any running test process was stopped.' });
    }
    return stop('blocked', { code: 'unexpected_error', message: `Validation stopped unexpectedly: ${errorText(error)}` });
  }
  if (isAborted() || tests.some((t) => t.status === 'cancelled')) {
    return stop('cancelled', { code: 'cancelled', message: 'Validation was cancelled; any running test process was stopped.' });
  }

  // 6. Acceptance criteria.
  // The plan's criteria were validated against this ticket (validateExecutionRecord), so evidence
  // declarations are checked against the selected ticket's own criteria.
  const criteria = assessAcceptanceCriteria(plan.acceptanceCriteria, tests, runTests, ticket.id);
  warnings.push(...evidenceDeclarationWarnings(plan.acceptanceCriteria, tests, ticket.id), ...regressionIdWarnings(plan.acceptanceCriteria, tests));
  for (const c of criteria) {
    add({
      id: `acceptance:${c.id}`,
      category: 'acceptance',
      status: c.status === 'passed' ? 'passed' : c.status === 'failed' ? 'failed' : 'skipped',
      basis: c.status === 'unverified' ? 'not_tested' : 'tested',
      message: c.reason,
    });
  }

  // 7. Validation must not have changed anything.
  const after = observeWorkspace(prepared, deps);
  const touched = [...after.changes.created, ...after.changes.modified, ...after.changes.deleted];
  if (touched.length > 0 || after.factoryChanges.length > 0 || after.metadataChanges.length > 0 || after.problem) {
    const what = [
      ...(touched.length > 0 ? [`workspace files changed during validation: ${touched.slice(0, 10).join(', ')}`] : []),
      ...(after.factoryChanges.length > 0 ? [`factory files changed during validation: ${after.factoryChanges.slice(0, 10).join(', ')}`] : []),
      ...(after.metadataChanges.length > 0 ? [`workspace git metadata changed during validation: ${after.metadataChanges.slice(0, 10).join(', ')}`] : []),
      ...(after.problem ? [after.problem.message] : []),
    ].join('; ');
    add({ id: 'workspace.unchanged-by-validation', category: 'workspace', status: 'failed', basis: 'static', message: what });
    errors.push({ code: 'workspace_modified', message: what });
  } else {
    add({ id: 'workspace.unchanged-by-validation', category: 'workspace', status: 'passed', basis: 'static', message: 'Validation changed no workspace or factory file (fingerprints before and after match).' });
  }

  const ran = tests.filter((t) => t.status !== 'not_run').length;
  return finish(decideStatus(checks, criteria), criteria, ran > 0 ? [`${ran} test file(s) were actually run under the test policy.`] : ['No test code was run.']);
}
