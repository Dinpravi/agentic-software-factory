import { describe, expect, it } from 'vitest';
import { validateExecution, type ValidateOptions } from '../../src/factory/validation/service.js';
import { validateValidationResult } from '../../src/factory/validation/result.js';
import type { ExecutionRecord, ObservedFileChanges, ValidationResult } from '../../src/types/index.js';
import { exited } from '../support/process.js';
import { GOOD_FILES, ev, fakeTests, setupValidation, tap, validationDeps, type ValidationSetup } from '../support/validation.js';

/**
 * Acceptance-criteria evidence is scoped to the test files the selected
 * execution created or modified. Older test files in a shared workspace
 * (earlier tickets reuse AC1, AC2, ...) run as regression checks only.
 */

const RUN: ValidateOptions = { runTests: true, testTimeoutMs: 60_000 };
const CURRENT = 'tests/csv.test.js';
const OLD = 'tests/old.test.js';
const OLD_SOURCE = "import test from 'node:test';\nimport assert from 'node:assert/strict';\n\ntest('AC1: at least 10 products are loaded', () => { assert.ok(true); });\n";
const WORKSPACE_FILES = { ...GOOD_FILES, [OLD]: OLD_SOURCE };
/** What the execution observed: everything except the older test file. */
const CHANGES: ObservedFileChanges = { created: Object.keys(GOOD_FILES).sort(), modified: [], deleted: [] };

type Cases = readonly (readonly [string, boolean])[];

/** Scripted runner: each test file reports its own cases; exit code 1 when any case fails. */
function runner(byFile: Readonly<Record<string, Cases>>) {
  return fakeTests((request) => {
    const cases = byFile[request.file] ?? [];
    return exited(tap(cases), { exitCode: cases.every(([, ok]) => ok) ? 0 : 1 });
  });
}

async function validate(setup: ValidationSetup, byFile: Readonly<Record<string, Cases>>, record: unknown = setup.record) {
  const tests = runner(byFile);
  const result = await validateExecution({ ticket: setup.ticket, execution: setup.execution, record }, setup.config, validationDeps(setup.tree, { tests }), RUN);
  if (!result.ok) throw new Error(`validation errored: ${result.error.message} ${JSON.stringify(result.error.issues)}`);
  expect(validateValidationResult(result.value).ok).toBe(true);
  return { result: result.value, calls: tests.calls.map((c) => c.file) };
}

const criterion = (result: ValidationResult, id: string) => result.acceptanceCriteria.find((c) => c.id === id);
const testResult = (result: ValidationResult, file: string) => result.tests.find((t) => t.file === file);
const check = (result: ValidationResult, id: string) => result.checks.find((c) => c.id === id);

describe('validateExecution: acceptance evidence is scoped to the execution', () => {
  it('A: an older file\'s passing AC1 test does not verify AC1 when the current test file lacks AC1', async () => {
    const setup = await setupValidation({ files: WORKSPACE_FILES, changes: CHANGES });
    const { result } = await validate(setup, {
      [OLD]: [['AC1: at least 10 products are loaded', true]],
      [CURRENT]: [[ev('AC2', 'uses UTF-8'), true]],
    });
    expect(criterion(result, 'AC1')).toMatchObject({ status: 'unverified', evidence: [] });
    expect(criterion(result, 'AC1')?.reason).toMatch(/tests\/old\.test\.js also names AC1, but it was not created or modified by this execution/);
    expect(criterion(result, 'AC2')).toMatchObject({ status: 'passed' });
    expect(result.status).toBe('partially_passed');
    expect(result.warnings).toContainEqual(expect.stringMatching(/^tests\/old\.test\.js cites AC1 in its test names, but it was not created or modified by this execution: those identifiers belong to an earlier test file/));
    expect(check(result, 'acceptance:AC1')).toMatchObject({ status: 'skipped', basis: 'not_tested' });
  });

  it('B: a passing AC1 test in a test file the execution created verifies AC1', async () => {
    const setup = await setupValidation();
    const { result } = await validate(setup, { [CURRENT]: [[ev('AC1', 'exports filtered rows'), true], [ev('AC2', 'uses UTF-8'), true]] });
    expect(result.status).toBe('passed');
    expect(criterion(result, 'AC1')).toMatchObject({ status: 'passed', evidence: [`Test "${ev('AC1', 'exports filtered rows')}" in ${CURRENT} passed when run (exit code 0); it declares evidence for AC1.`] });
    expect(testResult(result, CURRENT)?.scope).toBe('current_execution');
    expect(result.warnings).toEqual([]);
  });

  it('B: a test file the execution modified also counts as current evidence', async () => {
    const setup = await setupValidation({ files: WORKSPACE_FILES, changes: { ...CHANGES, modified: [OLD] } });
    const { result } = await validate(setup, {
      [OLD]: [['AC1: at least 10 products are loaded', true], [ev('AC1', 'stores a submitted enquiry'), true]],
      [CURRENT]: [[ev('AC2', 'uses UTF-8'), true]],
    });
    expect(testResult(result, OLD)?.scope).toBe('current_execution');
    // Only the declared case counts; the plain "AC1: ..." name in the same file does not.
    expect(criterion(result, 'AC1')).toMatchObject({ status: 'passed', evidence: [expect.stringContaining('stores a submitted enquiry')] });
  });

  it('C: when an older and a current file both cite AC1, only the current one contributes evidence', async () => {
    const setup = await setupValidation({ files: WORKSPACE_FILES, changes: CHANGES });
    const { result } = await validate(setup, {
      [OLD]: [['AC1: at least 10 products are loaded', true]],
      [CURRENT]: [[ev('AC1', 'exports filtered rows'), true], [ev('AC2', 'uses UTF-8'), true]],
    });
    expect(criterion(result, 'AC1')?.evidence).toEqual([`Test "${ev('AC1', 'exports filtered rows')}" in ${CURRENT} passed when run (exit code 0); it declares evidence for AC1.`]);
    expect(result.status).toBe('passed');
    expect(result.warnings).toHaveLength(1);
  });

  it('C: a failing older AC1 test fails validation as a regression, but does not fail or support AC1', async () => {
    const setup = await setupValidation({ files: WORKSPACE_FILES, changes: CHANGES });
    const { result } = await validate(setup, {
      [OLD]: [['AC1: at least 10 products are loaded', false]],
      [CURRENT]: [[ev('AC1', 'exports filtered rows'), true], [ev('AC2', 'uses UTF-8'), true]],
    });
    expect(criterion(result, 'AC1')).toMatchObject({ status: 'passed', evidence: [expect.stringContaining(CURRENT)] });
    expect(check(result, `test:${OLD}`)).toMatchObject({ status: 'failed', basis: 'tested' });
    expect(result.status).toBe('failed');
  });

  it('D: older test files still run and are reported separately as regression checks', async () => {
    const setup = await setupValidation({ files: WORKSPACE_FILES, changes: CHANGES });
    const { result, calls } = await validate(setup, {
      [OLD]: [['AC1: at least 10 products are loaded', true]],
      [CURRENT]: [[ev('AC1', 'exports filtered rows'), true], [ev('AC2', 'uses UTF-8'), true]],
    });
    // Current files run first, so the test-file limit can never drop them.
    expect(calls).toEqual([CURRENT, OLD]);
    expect(result.tests.map((t) => [t.file, t.scope, t.status])).toEqual([
      [CURRENT, 'current_execution', 'passed'],
      [OLD, 'regression', 'passed'],
    ]);
    expect(check(result, `test:${OLD}`)).toMatchObject({ status: 'passed', basis: 'tested', message: expect.stringMatching(/^Regression check \(not created or modified by this execution, never acceptance evidence\): Ran and passed/) });
    expect(check(result, `test:${CURRENT}`)?.message).toMatch(/^Ran and passed/);
    expect(check(result, 'test.evidence-scope')).toMatchObject({ status: 'passed', basis: 'static' });
    expect(check(result, 'test.evidence-scope')?.message).toBe(
      `Acceptance-criteria evidence may come only from the 1 test file(s) this execution created or modified: ${CURRENT}. ` +
        `1 other test file(s) run only as regression checks and never count as acceptance evidence: ${OLD}.`,
    );
    expect(result.evidence.notes).toContain('Acceptance-criteria evidence comes only from test files this execution created or modified; other test files are regression checks.');
  });

  it('D: with no current test file, regressions still run and every criterion stays unverified', async () => {
    const changes: ObservedFileChanges = { created: ['src/csv.js', 'package.json'], modified: [], deleted: [] };
    const setup = await setupValidation({ files: WORKSPACE_FILES, changes });
    const { result, calls } = await validate(setup, {
      [OLD]: [['AC1: at least 10 products are loaded', true]],
      [CURRENT]: [[ev('AC1', 'exports filtered rows'), true], [ev('AC2', 'uses UTF-8'), true]],
    });
    expect(calls.sort()).toEqual([CURRENT, OLD]);
    expect(result.tests.every((t) => t.scope === 'regression')).toBe(true);
    expect(result.acceptanceCriteria.map((c) => c.status)).toEqual(['unverified', 'unverified']);
    expect(criterion(result, 'AC2')?.reason).toMatch(/This execution created or modified no test file/);
    expect(check(result, 'test.evidence-scope')).toMatchObject({ status: 'skipped', basis: 'not_tested' });
    expect(result.status).toBe('not_verifiable');
  });

  it('E: missing execution file metadata is rejected as invalid input, never treated as evidence', async () => {
    const setup = await setupValidation({ files: WORKSPACE_FILES, changes: CHANGES });
    const { files: _files, ...withoutFiles } = setup.execution;
    for (const execution of [withoutFiles, { ...setup.execution, files: null }, { ...setup.execution, files: { created: OLD, modified: [], deleted: [] } }]) {
      const result = await validateExecution({ ticket: setup.ticket, execution, record: setup.record }, setup.config, validationDeps(setup.tree), RUN);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('invalid_input');
    }
  });

  it('E: malformed paths in the execution\'s file lists never promote an older test file', async () => {
    const setup = await setupValidation({
      files: WORKSPACE_FILES,
      changes: { created: [...CHANGES.created, './tests/old.test.js', 'tests/../tests/old.test.js'], modified: ['TESTS/old.test.js', ' tests/old.test.js'], deleted: [] },
    });
    const { result } = await validate(setup, {
      [OLD]: [['AC1: at least 10 products are loaded', true]],
      [CURRENT]: [[ev('AC2', 'uses UTF-8'), true]],
    });
    expect(testResult(result, OLD)?.scope).toBe('regression');
    expect(criterion(result, 'AC1')).toMatchObject({ status: 'unverified', evidence: [] });
  });

  it('E: an older test file listed as changed but absent from the post-execution manifest is not current evidence', async () => {
    const setup = await setupValidation({ files: WORKSPACE_FILES, changes: { ...CHANGES, modified: [OLD] } });
    const manifest = setup.record.workspaceAfter;
    expect(manifest).not.toBeNull();
    const entries = Object.fromEntries(Object.entries(manifest?.entries ?? {}).filter(([rel]) => rel !== OLD));
    const record: ExecutionRecord = { ...setup.record, workspaceAfter: manifest === null ? null : { ...manifest, entries } };
    const { result } = await validate(setup, {
      [OLD]: [['AC1: at least 10 products are loaded', true]],
      [CURRENT]: [[ev('AC2', 'uses UTF-8'), true]],
    }, record);
    expect(testResult(result, OLD)?.scope).toBe('regression');
    expect(criterion(result, 'AC1')).toMatchObject({ status: 'unverified', evidence: [] });
    // The inconsistency itself is also reported.
    expect(check(result, 'workspace.since-execution')?.status).toBe('failed');
  });

  it('false mapping: an executed "AC1: ..." test written for other work does not verify this ticket\'s AC1', async () => {
    const setup = await setupValidation();
    const { result } = await validate(setup, { [CURRENT]: [['AC1: Customer can submit enquiries', true], [ev('AC2', 'uses UTF-8'), true]] });
    expect(criterion(result, 'AC1')).toMatchObject({ status: 'unverified', evidence: [] });
    expect(criterion(result, 'AC1')?.reason).toMatch(/names AC1 without an evidence declaration/);
    expect(result.status).toBe('partially_passed');
  });

  it('cross-ticket: a current test declaring another ticket\'s AC1 is ignored and reported in the warnings', async () => {
    const setup = await setupValidation();
    const other = ev('AC1', 'submits an enquiry', 'T-20261205-0000000000ff');
    const { result } = await validate(setup, { [CURRENT]: [[other, true], [ev('AC2', 'uses UTF-8'), true]] });
    expect(criterion(result, 'AC1')).toMatchObject({ status: 'unverified', evidence: [] });
    expect(result.warnings).toContain(
      `Test "${other}" in ${CURRENT} was not used as acceptance-criteria evidence for AC1: it declares evidence for another ticket (T-20261205-0000000000ff), not ${setup.ticket.id}.`,
    );
  });

  it('invalid metadata: a declaration naming a criterion the plan does not have is ignored', async () => {
    const setup = await setupValidation();
    const { result } = await validate(setup, { [CURRENT]: [[ev(['AC1', 'AC3'], 'exports and more'), true], [ev('AC2', 'uses UTF-8'), true]] });
    expect(criterion(result, 'AC1')).toMatchObject({ status: 'unverified' });
    expect(result.warnings.some((w) => w.includes('AC3, which is not an acceptance criterion of'))).toBe(true);
  });
});
