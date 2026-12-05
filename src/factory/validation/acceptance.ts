import { redactSecrets } from '../../safety/redact.js';
import type { AcceptanceCriterion, AcceptanceCriterionResult, TestFileResult, WorkspaceManifest } from '../../types/index.js';
import { caseEvidence, formatEvidenceDeclaration } from './evidence-declaration.js';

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

/** A test name as shown in a warning: redacted and bounded. */
function shownName(name: string): string {
  const clean = redactSecrets(name);
  return clean.length <= 200 ? clean : `${clean.slice(0, 199)}…`;
}

interface CollectedEvidence {
  readonly passed: ReadonlyMap<string, readonly string[]>;
  readonly failed: ReadonlyMap<string, readonly string[]>;
  /**
   * Current-execution test cases whose declaration was ignored, with why, and the
   * plan criteria their names mention (empty when none can be identified).
   */
  readonly ignored: readonly { readonly file: string; readonly name: string; readonly reason: string; readonly criterionIds: readonly string[] }[];
  /** Per criterion: current-execution files whose test names cite its ID without a declaration. */
  readonly undeclared: ReadonlyMap<string, readonly string[]>;
}

/**
 * Collects declared evidence from completed test runs of files this
 * execution created or modified. Nothing else is looked at.
 */
function collectEvidence(criteria: readonly AcceptanceCriterion[], tests: readonly TestFileResult[], ticketId: string): CollectedEvidence {
  const ids = new Set(criteria.map((c) => c.id));
  const passed = new Map<string, string[]>();
  const failed = new Map<string, string[]>();
  const ignored: { file: string; name: string; reason: string; criterionIds: string[] }[] = [];
  const undeclared = new Map<string, string[]>();
  const push = (map: Map<string, string[]>, key: string, value: string) => {
    const list = map.get(key) ?? [];
    if (!list.includes(value)) list.push(value);
    map.set(key, list);
  };
  for (const run of tests.filter(isCurrent).filter(isCompleted)) {
    for (const testCase of run.cases) {
      const decided = caseEvidence(testCase.name, ticketId, ids);
      if (decided.kind === 'ignored') {
        // The same test reported twice (same file and name) is recorded once.
        if (!ignored.some((i) => i.file === run.file && i.name === testCase.name)) {
          ignored.push({ file: run.file, name: testCase.name, reason: decided.reason, criterionIds: criteria.map((c) => c.id).filter((id) => mentions(testCase.name, id)) });
        }
        continue;
      }
      if (decided.kind === 'none') {
        for (const id of ids) if (mentions(testCase.name, id)) push(undeclared, id, run.file);
        continue;
      }
      const line = `Test "${testCase.name}" in ${run.file} ${testCase.passed ? 'passed' : 'failed'} when run (exit code ${run.exitCode ?? 'none'}); it declares evidence for ${decided.criterionIds.join(', ')}.`;
      for (const id of decided.criterionIds) push(testCase.passed ? passed : failed, id, line);
    }
  }
  return { passed, failed, ignored, undeclared };
}

/**
 * Maps evidence to the plan's acceptance criteria.
 *
 * The only evidence accepted is an executed test case that
 * - ran to completion in a test file the selected execution created or
 *   modified (`scope: "current_execution"`; regression files never count),
 *   and
 * - declares the criterion explicitly in its name with an evidence
 *   declaration for the selected ticket ("[evidence <ticket-id> AC1]"; see
 *   evidence-declaration.ts), listing only the plan's criteria.
 *
 * A criterion ID alone in a test name ("AC1: ...") is not evidence: IDs
 * repeat across tickets. Missing, malformed, ambiguous or unrelated
 * declarations count for nothing. File existence, syntax checks and the
 * execution provider's report never mark a criterion passed:
 * - passed: at least one declared test case passed and none failed.
 * - failed: a declared test case failed.
 * - unverified: no completed declared test case covers the criterion.
 */
export function assessAcceptanceCriteria(
  criteria: readonly AcceptanceCriterion[],
  tests: readonly TestFileResult[],
  testsEnabled: boolean,
  ticketId: string,
): AcceptanceCriterionResult[] {
  const current = tests.filter(isCurrent);
  const completed = current.filter(isCompleted);
  const inconclusive = current.filter(isInconclusive);
  const evidence = collectEvidence(criteria, tests, ticketId);

  return criteria.map((criterion) => {
    const passedEvidence = evidence.passed.get(criterion.id) ?? [];
    const failedEvidence = evidence.failed.get(criterion.id) ?? [];
    const base = { id: criterion.id, description: criterion.description };
    if (failedEvidence.length > 0) {
      return { ...base, status: 'failed' as const, evidence: [...failedEvidence, ...passedEvidence], reason: `An executed test declaring evidence for ${criterion.id} failed.` };
    }
    if (passedEvidence.length > 0) {
      return {
        ...base,
        status: 'passed' as const,
        evidence: passedEvidence,
        reason: `An executed test declaring evidence for ${criterion.id} passed. The test was generated with the code, so review that it really checks the criterion.`,
      };
    }
    let reason: string;
    if (!testsEnabled) reason = 'Test execution was not enabled (--run-tests), so no test evidence exists. File existence alone does not verify a criterion.';
    else if (tests.length === 0) reason = 'No test file was run, so there is no independent evidence for this criterion.';
    else if (current.length === 0) reason = 'This execution created or modified no test file, so no test can serve as evidence for this criterion.';
    else if (completed.length === 0 && inconclusive.length === 0) {
      reason = 'No test file created or modified by this execution was run, so there is no independent evidence for this criterion.';
    } else if (completed.length === 0) reason = 'No test run completed (timeouts, errors or cancellation), so the criterion could not be verified.';
    else {
      reason = `No executed test in a test file created or modified by this execution declares evidence for ${criterion.id} (its name must contain ${JSON.stringify(formatEvidenceDeclaration(ticketId, [criterion.id]))}), so the criterion could not be linked to test evidence.`;
      const undeclared = evidence.undeclared.get(criterion.id) ?? [];
      if (undeclared.length > 0) reason += ` ${undeclared.join(', ')} ${undeclared.length === 1 ? 'names' : 'name'} ${criterion.id} without an evidence declaration; a criterion ID in a test name is not evidence.`;
      const ignoredHere = evidence.ignored.filter((i) => i.criterionIds.includes(criterion.id)).length;
      if (ignoredHere > 0) reason += ` ${ignoredHere} test case(s) naming ${criterion.id} with an invalid evidence declaration were ignored (see warnings).`;
    }
    const ignoredFiles = regressionFilesNaming(criterion.id, tests);
    if (ignoredFiles.length > 0) {
      reason += ` ${ignoredFiles.join(', ')} also ${ignoredFiles.length === 1 ? 'names' : 'name'} ${criterion.id}, but ${ignoredFiles.length === 1 ? 'it was' : 'they were'} not created or modified by this execution, so ${ignoredFiles.length === 1 ? 'it counts' : 'they count'} only as a regression check.`;
    }
    return { ...base, status: 'unverified' as const, evidence: [], reason };
  });
}

/**
 * One warning per current-execution test case whose evidence declaration was
 * ignored, naming the criteria it refers to when its name identifies them.
 */
export function evidenceDeclarationWarnings(criteria: readonly AcceptanceCriterion[], tests: readonly TestFileResult[], ticketId: string): string[] {
  return collectEvidence(criteria, tests, ticketId).ignored.map(
    (i) => `Test "${shownName(i.name)}" in ${i.file} was not used as acceptance-criteria evidence${i.criterionIds.length > 0 ? ` for ${i.criterionIds.join(', ')}` : ''}: ${i.reason}.`,
  );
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
