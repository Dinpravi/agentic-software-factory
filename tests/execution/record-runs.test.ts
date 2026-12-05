import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_VALIDATION_TEST_TIMEOUT_MS, MAX_VALIDATION_TEST_TIMEOUT_MS, loadValidationConfig } from '../../src/factory/config.js';
import { buildExecutionRecord, manifestToSnapshot, snapshotToManifest, validateExecutionRecord } from '../../src/factory/execution/record.js';
import { RunsRepository } from '../../src/factory/runs/repository.js';
import type { ValidationResult } from '../../src/types/index.js';
import { FACTORY_ROOT } from '../support/execution.js';
import { MemoryFileStorage, fsError } from '../support/fakes.js';
import { makeTicket } from '../support/tickets.js';
import { EXEC_ID, setupValidation } from '../support/validation.js';

const RUNS = path.join(FACTORY_ROOT, 'runs');

describe('execution record', () => {
  it('round-trips a workspace snapshot through a JSON manifest', async () => {
    const { record, ticket } = await setupValidation();
    expect(record.workspaceAfter).not.toBeNull();
    const manifest = record.workspaceAfter;
    if (manifest === null) return;
    expect(Object.keys(manifest.entries)).toEqual(['.gitkeep', 'package.json', 'src/csv.js', 'tests/csv.test.js']);
    const parsed = JSON.parse(JSON.stringify(record)) as unknown;
    const valid = validateExecutionRecord(parsed, ticket);
    expect(valid.ok).toBe(true);
    expect(snapshotToManifest(manifestToSnapshot(manifest))).toEqual(manifest);
  });

  it('allows a record without a manifest', async () => {
    const { execution, plan, ticket } = await setupValidation();
    const record = buildExecutionRecord(execution, plan, null);
    expect(validateExecutionRecord(JSON.parse(JSON.stringify(record)), ticket).ok).toBe(true);
  });

  it.each([
    ['a plan citing requirements the ticket lacks', (r: Record<string, unknown>) => ({ ...r, plan: { ...(r.plan as object), steps: [{ id: 'S1', description: 'x', requirementIds: ['R9'], dependsOn: [] }] } })],
    ['another ticket', (r: Record<string, unknown>) => ({ ...r, ticketId: 'T-20261205-ffffffffffff' })],
    ['an unsafe manifest path', (r: Record<string, unknown>) => ({ ...r, workspaceAfter: { root: '/w', skippedDirs: [], entries: { '../x': { kind: 'other' } } } })],
    ['a bad manifest entry', (r: Record<string, unknown>) => ({ ...r, workspaceAfter: { root: '/w', skippedDirs: [], entries: { a: { kind: 'file', size: -1, fingerprint: 'x' } } } })],
    ['a relative manifest root', (r: Record<string, unknown>) => ({ ...r, workspaceAfter: { root: 'w', skippedDirs: [], entries: {} } })],
    ['an unknown field', (r: Record<string, unknown>) => ({ ...r, extra: true })],
    ['a bad execution ID', (r: Record<string, unknown>) => ({ ...r, executionId: '../x' })],
  ])('rejects %s', async (_label, mutate) => {
    const { record, ticket } = await setupValidation();
    expect(validateExecutionRecord(JSON.parse(JSON.stringify(record)), ticket).ok).toBe(true);
    const tampered = mutate(JSON.parse(JSON.stringify(record)) as Record<string, unknown>);
    expect(validateExecutionRecord(tampered, ticket).ok).toBe(false);
  });
});

describe('RunsRepository', () => {
  async function seeded() {
    const storage = new MemoryFileStorage([RUNS]);
    const runs = new RunsRepository(storage, RUNS);
    const { execution, record, ticket } = await setupValidation();
    return { storage, runs, execution, record, ticket };
  }

  it('saves and loads execution results and records, never overwriting', async () => {
    const { runs, execution, record, ticket } = await seeded();
    expect(runs.saveExecutionResult(execution)).toEqual({ ok: true, value: path.join(RUNS, `${EXEC_ID}.json`) });
    expect(runs.saveExecutionRecord(record)).toEqual({ ok: true, value: path.join(RUNS, `${EXEC_ID}.record.json`) });
    expect(runs.saveExecutionResult(execution)).toMatchObject({ ok: false, error: { code: 'exists' } });
    expect(runs.getExecutionResult(EXEC_ID)).toEqual({ ok: true, value: execution });
    expect(runs.getExecutionRecord(EXEC_ID, ticket)).toMatchObject({ ok: true, value: { executionId: EXEC_ID } });
  });

  it('finds a ticket\'s executions, newest first, skipping corrupt files', async () => {
    const { storage, runs, execution } = await seeded();
    runs.saveExecutionResult(execution);
    const newer = { ...execution, executionId: 'E-20261206-0a0b0c0d0e0f', completedAt: '2026-12-06T00:00:00.000Z' };
    runs.saveExecutionResult(newer);
    runs.saveExecutionResult({ ...execution, executionId: 'E-20261207-0a0b0c0d0e0f', ticketId: 'T-20261205-ffffffffffff' });
    storage.seed(path.join(RUNS, 'E-20261208-0a0b0c0d0e0f.json'), '{ broken');
    storage.seed(path.join(RUNS, 'notes.json'), '{}');
    const found = runs.findExecutions(execution.ticketId);
    expect(found.ok && found.value.executions.map((e) => e.executionId)).toEqual(['E-20261206-0a0b0c0d0e0f', EXEC_ID]);
    expect(found.ok && found.value.skipped).toEqual([{ file: 'E-20261208-0a0b0c0d0e0f.json', reason: 'E-20261208-0a0b0c0d0e0f.json is not valid JSON.' }]);
  });

  it('reports missing, invalid and mismatched files', async () => {
    const { storage, runs, execution } = await seeded();
    expect(runs.getExecutionResult(EXEC_ID)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(runs.getExecutionResult('../../etc/passwd')).toMatchObject({ ok: false, error: { code: 'invalid_id' } });
    storage.seed(path.join(RUNS, `${EXEC_ID}.json`), JSON.stringify({ ...execution, status: 'great' }));
    expect(runs.getExecutionResult(EXEC_ID)).toMatchObject({ ok: false, error: { code: 'corrupt' } });
    const other = 'E-20261209-0a0b0c0d0e0f';
    storage.seed(path.join(RUNS, `${other}.json`), JSON.stringify(execution));
    expect(runs.getExecutionResult(other)).toMatchObject({ ok: false, error: { code: 'corrupt', message: expect.stringContaining('contains execution') } });
    expect(runs.getExecutionRecord(EXEC_ID, makeTicket())).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('returns io errors from storage and an empty list when the runs directory is missing', async () => {
    const { storage, execution } = await seeded();
    storage.failOn('writeTextFileExclusive', fsError('EACCES'));
    const runs = new RunsRepository(storage, RUNS);
    expect(runs.saveExecutionResult(execution)).toMatchObject({ ok: false, error: { code: 'io', message: expect.stringContaining('EACCES') } });
    expect(new RunsRepository(new MemoryFileStorage(), RUNS).findExecutions('T-1')).toEqual({ ok: true, value: { executions: [], skipped: [] } });
  });

  it('only saves validation results with a valid ID', () => {
    const runs = new RunsRepository(new MemoryFileStorage([RUNS]), RUNS);
    expect(runs.saveValidationResult({ validationId: '../x' } as unknown as ValidationResult)).toMatchObject({ ok: false, error: { code: 'invalid_id' } });
  });
});

describe('loadValidationConfig', () => {
  it('defaults to a 2 minute test timeout and validates the setting', () => {
    expect(loadValidationConfig({})).toEqual({ ok: true, config: { testTimeoutMs: DEFAULT_VALIDATION_TEST_TIMEOUT_MS } });
    expect(DEFAULT_VALIDATION_TEST_TIMEOUT_MS).toBe(120_000);
    expect(loadValidationConfig({ FACTORY_VALIDATION_TEST_TIMEOUT_MS: '5000' })).toEqual({ ok: true, config: { testTimeoutMs: 5000 } });
    for (const bad of ['soon', '10', String(MAX_VALIDATION_TEST_TIMEOUT_MS + 1)]) {
      expect(loadValidationConfig({ FACTORY_VALIDATION_TEST_TIMEOUT_MS: bad })).toMatchObject({ ok: false, issues: [{ key: 'FACTORY_VALIDATION_TEST_TIMEOUT_MS' }] });
    }
  });
});
