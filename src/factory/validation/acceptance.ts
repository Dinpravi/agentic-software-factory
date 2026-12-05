import type { AcceptanceCriterion, AcceptanceCriterionResult, TestFileResult } from '../../types/index.js';

function mentions(name: string, criterionId: string): boolean {
  // "AC1" matches "AC1: ..." or "[AC1]" but not "AC10".
  const escaped = criterionId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^A-Za-z0-9])${escaped}(?![0-9])`, 'i').test(name);
}

/**
 * Maps evidence to the plan's acceptance criteria.
 *
 * The only evidence accepted is an executed test case whose name cites the
 * criterion ID (e.g. "AC1: exports filtered rows"), from a test file that ran
 * to completion. File existence, syntax checks and the execution provider's
 * report never mark a criterion passed:
 * - passed: at least one such test case passed and none failed.
 * - failed: such a test case failed.
 * - unverified: no completed test run cites the criterion.
 */
export function assessAcceptanceCriteria(
  criteria: readonly AcceptanceCriterion[],
  tests: readonly TestFileResult[],
  testsEnabled: boolean,
): AcceptanceCriterionResult[] {
  const completed = tests.filter((t) => t.status === 'passed' || t.status === 'failed');
  const inconclusive = tests.filter((t) => t.status === 'timeout' || t.status === 'error' || t.status === 'cancelled');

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
    else if (completed.length === 0 && inconclusive.length === 0) reason = 'No test file was run, so there is no independent evidence for this criterion.';
    else if (completed.length === 0) reason = 'No test run completed (timeouts, errors or cancellation), so the criterion could not be verified.';
    else reason = `No executed test case names ${criterion.id}, so the criterion could not be linked to test evidence.`;
    return { ...base, status: 'unverified' as const, evidence: [], reason };
  });
}
