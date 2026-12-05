import path from 'node:path';
import type { ClockPort } from '../../adapters/clock.js';
import type { ProcessOutcome } from '../../adapters/process.js';
import type { WorkspaceSnapshot } from '../../adapters/workspace.js';
import { defaultSafetyEngine, type SafetyEngine } from '../../safety/engine.js';
import { REVIEW_WORKSPACE_PATHS } from '../../safety/policy.js';
import { redactSecrets } from '../../safety/redact.js';
import { isSensitivePath } from '../../safety/sensitive-files.js';
import {
  VALIDATION_SCHEMA_VERSION,
  type AcceptanceCriterionResult,
  type EvidenceBasis,
  type FactoryConfig,
  type FileInspection,
  type FileLanguage,
  type ImplementationPlan,
  type Result,
  type SyntaxVerdict,
  type TestCaseResult,
  type TestFileResult,
  type TestFileScope,
  type ValidationCheck,
  type ValidationErrorDetail,
  type ValidationResult,
  type ValidationStatus,
  type WorkspaceManifest,
} from '../../types/index.js';
import { manifestToSnapshot } from '../execution/record.js';
import { diffSnapshots, observeWorkspace, prepareWorkspace, type PreparedWorkspace, type WorkspaceDeps } from '../execution/workspace.js';
import { assessAcceptanceCriteria, currentExecutionTestFiles, evidenceDeclarationWarnings, regressionIdWarnings } from './acceptance.js';
import type { ValidationError } from './errors.js';
import { decodeText, findMalformedOutput, isJsonWithComments, languageOf, mayBeEmpty } from './files.js';
import { validateValidationInput } from './input-validation.js';
import type { SyntaxCheckerPort, TestRunnerPort, WorkspaceReaderPort } from './port.js';
import { decideStatus, validateValidationResult } from './result.js';
import { checkHtml, checkJson } from './syntax.js';
import { decideTestRun, discoverTestFiles, inspectPackageScripts, parseTap } from './test-policy.js';

export interface ValidationDeps extends WorkspaceDeps {
  readonly reader: WorkspaceReaderPort;
  readonly syntax: SyntaxCheckerPort;
  readonly tests: TestRunnerPort;
  readonly clock: ClockPort;
  readonly generateId: () => string;
  /** The Safety Engine; defaults to the central policy. Decides file reads and test runs. */
  readonly safety?: SafetyEngine;
}

export interface ValidateOptions {
  /** Explicit opt-in to run test code that passes the test policy. Default: false. */
  readonly runTests?: boolean;
  /** Time limit per test file. */
  readonly testTimeoutMs: number;
  readonly signal?: AbortSignal;
}

/** Limits that keep validation bounded on large or hostile workspaces. */
export const VALIDATION_LIMITS = {
  maxInspectedFiles: 2000,
  maxFileBytes: 5 * 1024 * 1024,
  maxScreenedFiles: 2000,
  maxProcessSyntaxChecks: 500,
  maxTestFiles: 50,
  maxTestOutputBytes: 1024 * 1024,
  maxExcerptChars: 1500,
} as const;

const NOTHING_RUN: readonly TestFileResult[] = [];

const POLICY_NOTES = [
  'Project scripts (package.json "test", lifecycle scripts) are inspected but never executed; npm and shells are never used.',
  'A test file runs only if it is JavaScript and static screening of it and its relative imports finds only allowed Node.js built-ins, no packages, no network/process/eval use, and no imports outside the workspace.',
  'Screening is a heuristic that refuses what it does not understand; it is not a sandbox.',
];

class Cancelled extends Error {}

function excerpt(text: string): string {
  const clean = redactSecrets(text).trim();
  const max = VALIDATION_LIMITS.maxExcerptChars;
  return clean.length <= max ? clean : `…${clean.slice(clean.length - max + 1)}`;
}

function errorText(error: unknown): string {
  return redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 500);
}

function countBases(checks: readonly ValidationCheck[]): Record<EvidenceBasis, number> {
  const counts: Record<EvidenceBasis, number> = { tested: 0, static: 0, not_tested: 0, not_supported: 0 };
  for (const c of checks) counts[c.basis]++;
  return counts;
}

function unverifiedAll(plan: ImplementationPlan, reason: string): AcceptanceCriterionResult[] {
  return plan.acceptanceCriteria.map((c) => ({ id: c.id, description: c.description, status: 'unverified' as const, evidence: [], reason }));
}

/**
 * Test cases from a test process's TAP output, with secret-shaped text in their
 * names redacted before the names enter results, evidence, warnings or output.
 */
function testCases(stdout: string): TestCaseResult[] {
  return parseTap(stdout).map((c) => ({ ...c, name: redactSecrets(c.name) }));
}

/** How a finished test process maps to a test file result. */
function testResultFrom(file: string, command: readonly string[], outcome: ProcessOutcome, timeoutMs: number): TestFileResult {
  const base = { file, command };
  switch (outcome.kind) {
    case 'not_found':
    case 'spawn_error':
      return { ...base, status: 'error', reason: `The test runner could not be started: ${errorText(outcome.message)}`, cases: [] };
    case 'timeout':
      return { ...base, status: 'timeout', reason: `Did not finish within ${Math.round(timeoutMs / 1000)} s and was stopped.`, durationMs: outcome.durationMs, cases: testCases(outcome.stdout), outputExcerpt: excerpt(`${outcome.stdout}\n${outcome.stderr}`) };
    case 'output_limit':
      return { ...base, status: 'error', reason: `Produced more than ${VALIDATION_LIMITS.maxTestOutputBytes} bytes of output and was stopped.`, durationMs: outcome.durationMs, cases: [], outputExcerpt: excerpt(outcome.stderr) };
    case 'aborted':
      return { ...base, status: 'cancelled', reason: 'Validation was cancelled; the test process was stopped.', durationMs: outcome.durationMs, cases: [] };
    case 'exited': {
      const cases = testCases(outcome.stdout);
      const passed = outcome.exitCode === 0 && outcome.signal === null;
      const failedCases = cases.filter((c) => !c.passed).length;
      const reason = passed
        ? undefined
        : outcome.signal !== null
          ? `Terminated by signal ${outcome.signal}.`
          : `Exited with code ${outcome.exitCode}${failedCases > 0 ? `; ${failedCases} of ${cases.length} test case(s) failed` : ''}.`;
      return {
        ...base,
        status: passed ? 'passed' : 'failed',
        ...(reason !== undefined ? { reason } : {}),
        exitCode: outcome.exitCode,
        signal: outcome.signal,
        durationMs: outcome.durationMs,
        cases,
        outputExcerpt: excerpt(`${outcome.stdout}\n${outcome.stderr}`),
      };
    }
  }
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

function checkSinceExecution(current: WorkspaceSnapshot, afterExecution: WorkspaceSnapshot | null, add: (c: ValidationCheck) => void): void {
  if (afterExecution === null) {
    add({ id: 'workspace.since-execution', category: 'workspace', status: 'skipped', basis: 'not_tested', message: 'No post-execution manifest was recorded, so later changes cannot be detected.' });
    return;
  }
  const diff = diffSnapshots(afterExecution, current);
  const parts = (['created', 'modified', 'deleted'] as const)
    .filter((k) => diff[k].length > 0)
    .map((k) => `${k}: ${diff[k].slice(0, 10).join(', ')}${diff[k].length > 10 ? ', …' : ''}`);
  add(
    parts.length === 0
      ? { id: 'workspace.since-execution', category: 'workspace', status: 'passed', basis: 'static', message: 'The workspace is unchanged since the execution (all fingerprints match).' }
      : { id: 'workspace.since-execution', category: 'workspace', status: 'failed', basis: 'static', message: `The workspace changed after the execution, so it is not what was executed (${parts.join('; ')}).` },
  );
}


function checkUnexpectedFiles(created: readonly string[], current: WorkspaceSnapshot, add: (c: ValidationCheck) => void, warnings: string[]): void {
  const problems: string[] = [];
  for (const rel of created) {
    const entry = current.entries.get(rel);
    if (entry?.kind === 'symlink') problems.push(`${rel} is a symbolic link`);
    else if (entry?.kind === 'other') problems.push(`${rel} is not a regular file`);
    if (isSensitivePath(rel)) problems.push(`${rel} looks like a credential file`);
    if (REVIEW_WORKSPACE_PATHS.some((p) => rel === p || rel.startsWith(p))) warnings.push(`The execution created ${rel} (CI, git hook or tool configuration); review it before using the project.`);
    if (entry?.kind === 'file' && entry.size > VALIDATION_LIMITS.maxFileBytes) warnings.push(`The execution created a large file: ${rel} (${entry.size} bytes).`);
  }
  add(
    problems.length === 0
      ? { id: 'workspace.unexpected-files', category: 'workspace', status: 'passed', basis: 'static', message: 'Every file the execution created is a regular file and none looks like a credential file.' }
      : { id: 'workspace.unexpected-files', category: 'workspace', status: 'failed', basis: 'static', message: `Unexpected files: ${problems.slice(0, 10).join('; ')}.` },
  );
}

function inSkippedDir(rel: string, snapshot: WorkspaceSnapshot): boolean {
  return snapshot.skippedDirs.some((d) => rel === d || rel.startsWith(`${d}/`));
}

async function inspectFiles(
  changes: { readonly created: readonly string[]; readonly modified: readonly string[]; readonly deleted: readonly string[] },
  current: WorkspaceSnapshot,
  root: string,
  deps: ValidationDeps,
  add: (c: ValidationCheck) => void,
  files: FileInspection[],
  contents: Map<string, string | null>,
  warnings: string[],
  ensureNotAborted: () => void,
  signal: AbortSignal | undefined,
): Promise<void> {
  const expected = [
    ...changes.created.map((p) => ({ path: p, change: 'created' as const })),
    ...changes.modified.map((p) => ({ path: p, change: 'modified' as const })),
  ].sort((a, b) => a.path.localeCompare(b.path));
  let processChecks = 0;

  for (const [index, item] of expected.entries()) {
    ensureNotAborted();
    const rel = item.path;
    const language = languageOf(rel);
    const record = (status: FileInspection['status'], syntax: SyntaxVerdict, size?: number) =>
      files.push({ path: rel, change: item.change, language, ...(size !== undefined ? { size } : {}), status, syntax });

    if (index >= VALIDATION_LIMITS.maxInspectedFiles) {
      add({ id: `file:${rel}`, category: 'file', status: 'skipped', basis: 'not_tested', target: rel, message: `Not inspected: more than ${VALIDATION_LIMITS.maxInspectedFiles} changed files.` });
      record('not_inspected', 'not_checked');
      continue;
    }
    const entry = current.entries.get(rel);
    if (entry === undefined) {
      if (inSkippedDir(rel, current)) {
        add({ id: `file:${rel}`, category: 'file', status: 'skipped', basis: 'not_tested', target: rel, message: 'Not inspected: inside a directory the validator does not track (.git, node_modules).' });
        record('not_inspected', 'not_checked');
      } else {
        add({ id: `file:${rel}`, category: 'file', status: 'failed', basis: 'static', target: rel, message: `${rel} was ${item.change} by the execution but no longer exists.` });
        record('problem', 'not_checked');
      }
      continue;
    }
    if (entry.kind !== 'file') {
      add({ id: `file:${rel}`, category: 'file', status: 'skipped', basis: 'not_tested', target: rel, message: `Not inspected: ${rel} is ${entry.kind === 'symlink' ? 'a symbolic link (never followed)' : 'not a regular file'}.` });
      record('not_inspected', 'not_checked');
      continue;
    }

    const access = (deps.safety ?? defaultSafetyEngine).evaluate({ kind: 'file_access', access: 'read', path: rel });
    if (access.decision !== 'allowed') {
      add({ id: `file:${rel}`, category: 'file', status: 'failed', basis: 'static', target: rel, message: `Not read (${access.policyId}): ${access.reason}` });
      record('problem', 'not_checked', entry.size);
      continue;
    }
    const read = deps.reader.read(root, rel, VALIDATION_LIMITS.maxFileBytes);
    if (!read.ok) {
      const tooLarge = read.error.code === 'too_large';
      add({ id: `file:${rel}`, category: 'file', status: tooLarge ? 'skipped' : 'failed', basis: tooLarge ? 'not_tested' : 'static', target: rel, message: `${rel}: ${read.error.message}` });
      record(tooLarge ? 'not_inspected' : 'problem', 'not_checked', entry.size);
      continue;
    }
    const { bytes, size } = read.value;
    if (size === 0 && !mayBeEmpty(rel)) {
      add({ id: `file:${rel}`, category: 'file', status: 'failed', basis: 'static', target: rel, message: `${rel} is empty.` });
      record('problem', 'not_checked', size);
      continue;
    }
    if (language === 'binary') {
      add({ id: `file:${rel}`, category: 'file', status: 'passed', basis: 'static', target: rel, message: `${rel} exists and is readable (${size} bytes; binary, content not inspected).` });
      record('ok', 'not_applicable', size);
      continue;
    }
    const text = decodeText(bytes);
    if (text === null) {
      const known = language !== 'other';
      add({
        id: `file:${rel}`,
        category: 'file',
        status: known ? 'failed' : 'skipped',
        basis: known ? 'static' : 'not_supported',
        target: rel,
        message: known ? `${rel} is not valid UTF-8 text.` : `${rel} is not UTF-8 text; its format is not supported.`,
      });
      record(known ? 'problem' : 'not_inspected', 'not_checked', size);
      continue;
    }
    contents.set(rel, text);
    const malformed = size === 0 ? [] : findMalformedOutput(rel, language, text);
    add(
      malformed.length === 0
        ? { id: `file:${rel}`, category: 'file', status: 'passed', basis: 'static', target: rel, message: `${rel} exists, is readable and ${size === 0 ? 'is allowed to be empty' : `is not empty (${size} bytes)`}.` }
        : { id: `file:${rel}`, category: 'file', status: 'failed', basis: 'static', target: rel, message: `Malformed output: ${malformed.join('; ')}.` },
    );

    // Syntax.
    const verdict = await checkSyntax(rel, language, text, root, deps, add, warnings, processChecks, signal);
    if (verdict.usedProcess) processChecks++;
    record(malformed.length === 0 ? 'ok' : 'problem', verdict.syntax, size);
  }

  for (const rel of [...changes.deleted].sort()) {
    const present = current.entries.has(rel);
    add({
      id: `file:${rel}`,
      category: 'file',
      status: present ? 'failed' : 'passed',
      basis: 'static',
      target: rel,
      message: present ? `${rel} was deleted by the execution but exists again.` : `${rel} was deleted by the execution and is absent.`,
    });
    files.push({ path: rel, change: 'deleted', language: languageOf(rel), status: present ? 'problem' : 'ok', syntax: 'not_applicable' });
  }
}

async function checkSyntax(
  rel: string,
  language: FileLanguage,
  text: string,
  root: string,
  deps: ValidationDeps,
  add: (c: ValidationCheck) => void,
  warnings: string[],
  processChecks: number,
  signal: AbortSignal | undefined,
): Promise<{ syntax: SyntaxVerdict; usedProcess: boolean }> {
  const id = `syntax:${rel}`;
  const pass = (message: string) => add({ id, category: 'syntax', status: 'passed', basis: 'static', target: rel, message });
  const fail = (message: string, line?: number) =>
    add({ id, category: 'syntax', status: 'failed', basis: 'static', target: rel, message: `${rel}${line !== undefined ? `:${line}` : ''}: ${message}` });

  switch (language) {
    case 'text':
    case 'binary':
      return { syntax: 'not_applicable', usedProcess: false };
    case 'other':
      add({ id, category: 'syntax', status: 'skipped', basis: 'not_supported', target: rel, message: `No syntax check is available for ${path.posix.extname(rel) || 'this kind of'} file.` });
      return { syntax: 'not_supported', usedProcess: false };
    case 'json': {
      const outcome = checkJson(text);
      if (outcome.valid) {
        pass('Valid JSON (parsed).');
        return { syntax: 'valid', usedProcess: false };
      }
      if (isJsonWithComments(rel)) {
        add({ id, category: 'syntax', status: 'skipped', basis: 'not_supported', target: rel, message: `${rel} may contain comments (JSONC), which is not checked.` });
        return { syntax: 'not_supported', usedProcess: false };
      }
      fail(outcome.message, outcome.line);
      return { syntax: 'invalid', usedProcess: false };
    }
    case 'html': {
      const outcome = checkHtml(text);
      if (outcome.valid) pass('HTML structure is well formed (structural check, not full HTML validation).');
      else fail(outcome.message, outcome.line);
      return { syntax: outcome.valid ? 'valid' : 'invalid', usedProcess: false };
    }
    case 'javascript':
    case 'typescript': {
      if (processChecks >= VALIDATION_LIMITS.maxProcessSyntaxChecks) {
        add({ id, category: 'syntax', status: 'skipped', basis: 'not_tested', target: rel, message: `Not checked: more than ${VALIDATION_LIMITS.maxProcessSyntaxChecks} code files.` });
        return { syntax: 'not_checked', usedProcess: false };
      }
      const outcome = await deps.syntax.check({ language, root, path: rel, content: text, ...(signal ? { signal } : {}) });
      switch (outcome.status) {
        case 'valid':
          pass(`Parsed without syntax errors (${outcome.checker}; the code was not run${language === 'typescript' ? ', types were not checked' : ''}).`);
          return { syntax: 'valid', usedProcess: true };
        case 'invalid':
          fail(`${outcome.message} (${outcome.checker})`, outcome.line);
          return { syntax: 'invalid', usedProcess: true };
        case 'unsupported':
          add({ id, category: 'syntax', status: 'skipped', basis: 'not_supported', target: rel, message: outcome.message });
          return { syntax: 'not_supported', usedProcess: false };
        case 'error':
          if (signal?.aborted) throw new Cancelled();
          warnings.push(`Syntax check of ${rel} could not complete: ${outcome.message}`);
          add({ id, category: 'syntax', status: 'skipped', basis: 'not_tested', target: rel, message: `Not checked: ${outcome.message}` });
          return { syntax: 'not_checked', usedProcess: true };
      }
    }
  }
}

/** What decides the evidence scope: the execution's observed changes and the record's post-execution manifest. */
interface EvidenceScopeInput {
  readonly changes: unknown;
  readonly manifest: WorkspaceManifest | null;
}

async function validateTests(
  current: WorkspaceSnapshot,
  scope: EvidenceScopeInput,
  root: string,
  deps: ValidationDeps,
  contents: Map<string, string | null>,
  add: (c: ValidationCheck) => void,
  warnings: string[],
  runTests: boolean,
  options: ValidateOptions,
  ensureNotAborted: () => void,
): Promise<TestFileResult[]> {
  const allPaths = new Set([...current.entries].filter(([, e]) => e.kind === 'file').map(([p]) => p));

  // Project scripts: inspected, never run.
  if (allPaths.has('package.json')) {
    const text = contents.get('package.json') ?? readText('package.json', root, deps);
    if (text === null || text === undefined) {
      add({ id: 'test.package-scripts', category: 'test', status: 'skipped', basis: 'not_tested', target: 'package.json', message: 'package.json could not be read, so its scripts were not inspected.' });
    } else {
      const report = inspectPackageScripts(text);
      const shown = report.testScript !== undefined ? ` ("test": ${JSON.stringify(redactSecrets(report.testScript).slice(0, 200))})` : '';
      add({
        id: 'test.package-scripts',
        category: 'test',
        status: report.kind === 'unsupported' ? 'skipped' : 'passed',
        basis: report.kind === 'unsupported' ? 'not_tested' : 'static',
        target: 'package.json',
        message: `Inspected, not executed: ${report.message}${shown}.`,
      });
      if (report.lifecycleScripts.length > 0) {
        warnings.push(`package.json defines lifecycle scripts (${report.lifecycleScripts.join(', ')}); the factory never runs them, but npm would.`);
      }
    }
  }

  const testFiles = discoverTestFiles(allPaths);
  if (testFiles.length === 0) {
    add({ id: 'test.discovery', category: 'test', status: 'skipped', basis: 'not_tested', message: 'No test files were found in the workspace.' });
    return [];
  }
  add({ id: 'test.discovery', category: 'test', status: 'passed', basis: 'static', message: `Found ${testFiles.length} test file(s): ${testFiles.slice(0, 10).join(', ')}${testFiles.length > 10 ? ', …' : ''}.` });

  // Sources for screening: every JavaScript file, read without following links.
  const sources = new Map<string, string | null>();
  for (const rel of [...allPaths].filter((p) => languageOf(p) === 'javascript').slice(0, VALIDATION_LIMITS.maxScreenedFiles)) {
    const known = contents.get(rel);
    sources.set(rel, known !== undefined ? known : readText(rel, root, deps));
  }

  // Evidence scope: only test files this execution created or modified may
  // verify acceptance criteria; every other test file is a regression check.
  // Current files go first so the file limit never drops them.
  const currentFiles = currentExecutionTestFiles(scope.changes, testFiles, scope.manifest);
  const regressionFiles = testFiles.filter((f) => !currentFiles.has(f));
  const ordered = [...testFiles.filter((f) => currentFiles.has(f)), ...regressionFiles];
  add(evidenceScopeCheck([...currentFiles], regressionFiles));
  const scopeOf = (file: string): TestFileScope => (currentFiles.has(file) ? 'current_execution' : 'regression');
  const report = (check: ValidationCheck) =>
    add(check.target !== undefined && scopeOf(check.target) === 'regression' ? { ...check, message: `${REGRESSION_PREFIX}${check.message}` } : check);

  const results: TestFileResult[] = [];
  for (const [index, file] of ordered.entries()) {
    ensureNotAborted();
    const id = `test:${file}`;
    if (index >= VALIDATION_LIMITS.maxTestFiles) {
      results.push({ file, status: 'not_run', reason: `Not run: more than ${VALIDATION_LIMITS.maxTestFiles} test files.`, cases: [] });
      report({ id, category: 'test', status: 'skipped', basis: 'not_tested', target: file, message: `Not run: more than ${VALIDATION_LIMITS.maxTestFiles} test files.` });
      continue;
    }
    const decision = decideTestRun(file, sources, allPaths);
    // The central policy decides: screening refusals block, disabled execution needs review (--run-tests).
    const verdict = (deps.safety ?? defaultSafetyEngine).evaluate({ kind: 'test_run', file, enabled: runTests, screeningReasons: decision.run ? [] : decision.reasons });
    if (verdict.decision === 'blocked') {
      const reason = decision.run ? `Not run: ${verdict.reason}` : `Not run: refused by the test policy (${decision.reasons.join('; ')}).`;
      results.push({ file, status: 'not_run', reason, cases: [] });
      report({ id, category: 'test', status: 'skipped', basis: 'not_tested', target: file, message: reason });
      continue;
    }
    if (verdict.decision !== 'allowed') {
      const reason = 'Not run: test execution is disabled (use --run-tests). The policy screen found no hazard.';
      results.push({ file, status: 'not_run', reason, cases: [] });
      report({ id, category: 'test', status: 'skipped', basis: 'not_tested', target: file, message: reason });
      continue;
    }

    const { command, outcome } = await deps.tests.run({
      root,
      file,
      timeoutMs: options.testTimeoutMs,
      maxOutputBytes: VALIDATION_LIMITS.maxTestOutputBytes,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    const result = testResultFrom(file, command, outcome, options.testTimeoutMs);
    results.push(result);
    if (result.status === 'cancelled') break;
    if (result.status === 'error' && (outcome.kind === 'not_found' || outcome.kind === 'spawn_error')) {
      warnings.push(result.reason ?? 'The test runner could not be started.');
      report({ id, category: 'test', status: 'skipped', basis: 'not_tested', target: file, message: result.reason ?? 'Not run.' });
      continue;
    }
    const cases = result.cases.length > 0 ? ` (${result.cases.filter((c) => c.passed).length}/${result.cases.length} test cases passed)` : '';
    report({
      id,
      category: 'test',
      status: result.status === 'passed' ? 'passed' : 'failed',
      basis: 'tested',
      target: file,
      message: result.status === 'passed' ? `Ran and passed: exit code 0${cases}.` : `Ran and did not pass: ${result.reason ?? result.status}${cases}`,
    });
  }
  return results.map(({ file, ...rest }) => ({ file, scope: scopeOf(file), ...rest }));
}

const REGRESSION_PREFIX = 'Regression check (not created or modified by this execution, never acceptance evidence): ';

function evidenceScopeCheck(current: readonly string[], regression: readonly string[]): ValidationCheck {
  const list = (files: readonly string[]) => `${files.slice(0, 10).join(', ')}${files.length > 10 ? ', …' : ''}`;
  const regressionPart = regression.length > 0
    ? ` ${regression.length} other test file(s) run only as regression checks and never count as acceptance evidence: ${list(regression)}.`
    : '';
  return current.length > 0
    ? {
        id: 'test.evidence-scope',
        category: 'test',
        status: 'passed',
        basis: 'static',
        message: `Acceptance-criteria evidence may come only from the ${current.length} test file(s) this execution created or modified: ${list(current)}.${regressionPart}`,
      }
    : {
        id: 'test.evidence-scope',
        category: 'test',
        status: 'skipped',
        basis: 'not_tested',
        message: `This execution created or modified no test file, so no test can serve as acceptance-criteria evidence.${regressionPart}`,
      };
}

function readText(rel: string, root: string, deps: ValidationDeps): string | null {
  if ((deps.safety ?? defaultSafetyEngine).evaluate({ kind: 'file_access', access: 'read', path: rel }).decision !== 'allowed') return null;
  const read = deps.reader.read(root, rel, VALIDATION_LIMITS.maxFileBytes);
  return read.ok ? decodeText(read.value.bytes) : null;
}
