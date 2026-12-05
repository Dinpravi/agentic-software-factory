import type { AcceptanceCriterion, AcceptanceCriterionResult, TestFileResult, WorkspaceManifest } from '../../types/index.js';

function mentions(name: string, criterionId: string): boolean {
  // "AC1" matches "AC1: ..." or "[AC1]" but not "AC10".
  const escaped = criterionId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^A-Za-z0-9])${escaped}(?![0-9])`, 'i').test(name);
}

const isString = (value: unknown): value is string => typeof value === 'string';

/**
 * The test files the selected execution created or modified: the only files
 * whose test cases may count as acceptance-criteria evidence.
 *
 * A discovered test file qualifies only when
 * - it appears, exactly as discovered, in the execution's `created` or
 *   `modified` list (the factory's own snapshot comparison, never the
 *   provider's claims), and
 * - when the record holds a post-execution manifest, the manifest lists it
 *   as a regular file.
 *
 * Anything missing or malformed (no lists, non-string entries, paths that
 * are not canonical workspace-relative paths, files absent from the
 * manifest) qualifies nothing, so older tests are never promoted to current
 * evidence by bad metadata. Every other test file is a regression check.
 */
export function currentExecutionTestFiles(
  changes: unknown,
  testFiles: readonly string[],
  manifest: WorkspaceManifest | null,
): ReadonlySet<string> {
  if (typeof changes !== 'object' || changes === null) return new Set();
  const lists = changes as { readonly created?: unknown; readonly modified?: unknown };
  const listed = new Set<string>();
  for (const list of [lists.created, lists.modified]) {
    if (Array.isArray(list)) for (const entry of list) if (isString(entry)) listed.add(entry);
  }
  const inManifest = (file: string): boolean => {
    if (manifest === null) return true;
    if (!Object.prototype.hasOwnProperty.call(manifest.entries, file)) return false;
    return manifest.entries[file]?.kind === 'file';
  };
  return new Set(testFiles.filter((file) => listed.has(file) && inManifest(file)));
}

/** Results that may serve as acceptance evidence. Results without a scope never do. */
function isCurrent(test: TestFileResult): boolean {
  return test.scope === 'current_execution';
}

const isCompleted = (t: TestFileResult) => t.status === 'passed' || t.status === 'failed';
const isInconclusive = (t: TestFileResult) => t.status === 'timeout' || t.status === 'error' || t.status === 'cancelled';

/** Regression test files whose case names cite the criterion ID. */
function regressionFilesNaming(criterionId: string, tests: readonly TestFileResult[]): string[] {
  return tests.filter((t) => !isCurrent(t) && t.cases.some((c) => mentions(c.name, criterionId))).map((t) => t.file);
}

/**
 * Maps evidence to the plan's acceptance criteria.
 *
 * The only evidence accepted is an executed test case whose name cites the
 * criterion ID (e.g. "AC1: exports filtered rows"), from a test file that
 * ran to completion AND that the selected execution created or modified
 * (`scope: "current_execution"`). Regression test files (earlier tickets,
 * pre-existing tests) never count, even when their names cite the same ID:
 * criterion IDs are only unique within one ticket. File existence, syntax
 * checks and the execution provider's report never mark a criterion passed:
 * - passed: at least one such test case passed and none failed.
 * - failed: such a test case failed.
 * - unverified: no completed current-execution test run cites the criterion.
 */
export function assessAcceptanceCriteria(
  criteria: readonly AcceptanceCriterion[],
  tests: readonly TestFileResult[],
  testsEnabled: boolean,
): AcceptanceCriterionResult[] {
  const current = tests.filter(isCurrent);
  const completed = current.filter(isCompleted);
  const inconclusive = current.filter(isInconclusive);

  return criteria.map((criterion) => {
    const passedEvidence: string[] = [];
    const failedEvidence: string[] = [];
    for (const run of completed) {
      for (const testCase of run.cases) {
        if (!mentions(testCase.name, criterion.id)) continue;
        const line = `Test "${testCase.name}" in ${run.file} ${testCase.passed ? 'passed' : 'failed'} when run (exit code ${run.exitCode ?? 'none'}).`;
        (testCase.passed ? passedEvidence : failedEvidence).push(line);
      }
    }
    const base = { id: criterion.id, description: criterion.description };
    if (failedEvidence.length > 0) {
      return { ...base, status: 'failed' as const, evidence: [...failedEvidence, ...passedEvidence], reason: `An executed test for ${criterion.id} failed.` };
    }
    if (passedEvidence.length > 0) {
      return {
        ...base,
        status: 'passed' as const,
        evidence: passedEvidence,
        reason: `An executed test naming ${criterion.id} passed. The test was generated with the code, so review that it really checks the criterion.`,
      };
    }
    let reason: string;
    if (!testsEnabled) reason = 'Test execution was not enabled (--run-tests), so no test evidence exists. File existence alone does not verify a criterion.';
    else if (tests.length === 0) reason = 'No test file was run, so there is no independent evidence for this criterion.';
    else if (current.length === 0) reason = 'This execution created or modified no test file, so no test can serve as evidence for this criterion.';
    else if (completed.length === 0 && inconclusive.length === 0) {
      reason = 'No test file created or modified by this execution was run, so there is no independent evidence for this criterion.';
    } else if (completed.length === 0) reason = 'No test run completed (timeouts, errors or cancellation), so the criterion could not be verified.';
    else reason = `No executed test case names ${criterion.id} in a test file created or modified by this execution, so the criterion could not be linked to test evidence.`;
    const ignored = regressionFilesNaming(criterion.id, tests);
    if (ignored.length > 0) {
      reason += ` ${ignored.join(', ')} also ${ignored.length === 1 ? 'names' : 'name'} ${criterion.id}, but ${ignored.length === 1 ? 'it was' : 'they were'} not created or modified by this execution, so ${ignored.length === 1 ? 'it counts' : 'they count'} only as a regression check.`;
    }
    return { ...base, status: 'unverified' as const, evidence: [], reason };
  });
}

/**
 * One warning per regression test file whose executed test names cite IDs
 * of the current ticket's acceptance criteria: the IDs belong to that
 * earlier file (criterion IDs are only unique within a ticket), so its
 * results were not used as evidence.
 */
export function regressionIdWarnings(criteria: readonly AcceptanceCriterion[], tests: readonly TestFileResult[]): string[] {
  const warnings: string[] = [];
  for (const test of tests) {
    if (isCurrent(test)) continue;
    const ids = criteria.filter((c) => test.cases.some((tc) => mentions(tc.name, c.id))).map((c) => c.id);
    if (ids.length === 0) continue;
    warnings.push(
      `${test.file} cites ${ids.join(', ')} in its test names, but it was not created or modified by this execution: ` +
        'those identifiers belong to an earlier test file, so its results count only as regression checks, never as acceptance-criteria evidence for this ticket.',
    );
  }
  return warnings;
}
