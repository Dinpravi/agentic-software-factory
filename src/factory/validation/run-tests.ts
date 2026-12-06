import type { ProcessOutcome } from '../../adapters/process.js';
import type { WorkspaceSnapshot } from '../../adapters/workspace.js';
import { redactSecrets } from '../../safety/redact.js';
import type { TestCaseResult, TestFileResult, TestFileScope, ValidationCheck, WorkspaceManifest } from '../../types/index.js';
import { currentExecutionTestFiles } from './acceptance.js';
import { errorText, excerpt, readText, safetyOf, VALIDATION_LIMITS, type AddCheck, type ValidateOptions, type ValidationDeps } from './context.js';
import { languageOf } from './files.js';
import { decideTestRun, discoverTestFiles, inspectPackageScripts, parseTap } from './test-policy.js';

/** What decides the evidence scope: the execution's observed changes and the record's post-execution manifest. */
export interface EvidenceScopeInput {
  readonly changes: unknown;
  readonly manifest: WorkspaceManifest | null;
}

const REGRESSION_PREFIX = 'Regression check (not created or modified by this execution, never acceptance evidence): ';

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

/** Project scripts: inspected, never run. */
function inspectProjectScripts(allPaths: ReadonlySet<string>, root: string, deps: ValidationDeps, contents: ReadonlyMap<string, string | null>, add: AddCheck, warnings: string[]): void {
  if (!allPaths.has('package.json')) return;
  const text = contents.get('package.json') ?? readText('package.json', root, deps);
  if (text === null || text === undefined) {
    add({ id: 'test.package-scripts', category: 'test', status: 'skipped', basis: 'not_tested', target: 'package.json', message: 'package.json could not be read, so its scripts were not inspected.' });
    return;
  }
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

/**
 * Step 5 of validation: inspects package scripts, discovers and screens test
 * files, and runs those the policy allows (only with `runTests`). Test files
 * this execution created or modified are scoped `current_execution`; every
 * other test file is a `regression` check and never acceptance evidence.
 */
export async function validateTests(
  current: WorkspaceSnapshot,
  scope: EvidenceScopeInput,
  root: string,
  deps: ValidationDeps,
  contents: Map<string, string | null>,
  add: AddCheck,
  warnings: string[],
  runTests: boolean,
  options: ValidateOptions,
  ensureNotAborted: () => void,
): Promise<TestFileResult[]> {
  const allPaths = new Set([...current.entries].filter(([, e]) => e.kind === 'file').map(([p]) => p));

  inspectProjectScripts(allPaths, root, deps, contents, add, warnings);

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
    const verdict = safetyOf(deps).evaluate({ kind: 'test_run', file, enabled: runTests, screeningReasons: decision.run ? [] : decision.reasons });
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
