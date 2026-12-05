import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXECUTION_ID_PATTERN, createExecutionIdGenerator, isExecutionId } from '../../src/factory/execution/id.js';
import { validateExecutionInput } from '../../src/factory/execution/input-validation.js';
import { normalizeClaimedPath, reconcile } from '../../src/factory/execution/reconcile.js';
import { MAX_REPORT_TEXT_LENGTH, validateExecutionReport, validateExecutionResult } from '../../src/factory/execution/validation.js';
import type { ObservedFileChanges } from '../../src/types/index.js';
import { fixedClock, sequenceRandom } from '../support/fakes.js';
import { WORKSPACE, makePlan, makeReport } from '../support/execution.js';
import { makeTicket } from '../support/tickets.js';

const BOTH: ObservedFileChanges = { created: ['src/csv.ts', 'tests/csv.test.ts'], modified: [], deleted: [] };
const NONE: ObservedFileChanges = { created: [], modified: [], deleted: [] };

describe('execution IDs', () => {
  it('generates E- IDs from the injected clock and random source', () => {
    const next = createExecutionIdGenerator({ clock: fixedClock('2026-12-05T09:30:00.000Z'), random: sequenceRandom([0xa1, 0xb2, 0xc3, 0xd4, 0xe5, 0xf6]) });
    expect(next()).toBe('E-20261205-a1b2c3d4e5f6');
    expect(isExecutionId('E-20261205-a1b2c3d4e5f6')).toBe(true);
    expect(isExecutionId('T-20261205-a1b2c3d4e5f6')).toBe(false);
    expect(isExecutionId('E-20261205-../../etc')).toBe(false);
    expect(EXECUTION_ID_PATTERN.test('E-20261205-A1B2C3D4E5F6')).toBe(false);
  });
});

describe('validateExecutionInput', () => {
  it('accepts a validated ticket and plan', async () => {
    const ticket = makeTicket();
    expect(validateExecutionInput({ ticket, plan: await makePlan(ticket) }).ok).toBe(true);
  });

  it('rejects an invalid ticket, a finished ticket, a malformed plan and a plan for another ticket', async () => {
    const ticket = makeTicket();
    const plan = await makePlan(ticket);
    expect(validateExecutionInput({ ticket: { id: 'x' }, plan })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(validateExecutionInput({ ticket: makeTicket({ status: 'done' }), plan })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    const broken = validateExecutionInput({ ticket, plan: { ...plan, steps: 'nope' } });
    expect(broken).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(!broken.ok && broken.error.issues?.some((i) => i.path.startsWith('plan.'))).toBe(true);
    const other = makeTicket({ id: 'T-20261205-000000000001' });
    expect(validateExecutionInput({ ticket: other, plan })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  });
});

describe('validateExecutionReport', () => {
  it('accepts a well-formed report', async () => {
    const result = validateExecutionReport(makeReport(), await makePlan());
    expect(result.ok).toBe(true);
  });

  it('accepts reported local stand-ins, and reports without them', async () => {
    const plan = await makePlan();
    expect(validateExecutionReport(makeReport({ standIns: ['ERP: src/erp-stand-in.ts, fixed fictional prices'] }), plan).ok).toBe(true);
    expect(validateExecutionReport(makeReport({ standIns: [] }), plan).ok).toBe(true);
  });

  it.each([
    ['not an object', 'done'],
    ['unknown key', makeReport({ extra: 1 } as never)],
    ['unknown status', makeReport({ status: 'great' })],
    ['needs_clarification is not a provider status', makeReport({ status: 'needs_clarification' })],
    ['step outside the plan', makeReport({ steps: [{ stepId: 'S9', status: 'completed', notes: '' }] })],
    ['duplicate step', makeReport({ steps: [{ stepId: 'S1', status: 'completed', notes: '' }, { stepId: 'S1', status: 'failed', notes: '' }] })],
    ['bad step status', makeReport({ steps: [{ stepId: 'S1', status: 'done', notes: '' }] })],
    ['empty path', makeReport({ filesChanged: [{ path: '', change: 'created' }] })],
    ['NUL in path', makeReport({ filesChanged: [{ path: 'a\u0000b', change: 'created' }] })],
    ['bad change kind', makeReport({ filesChanged: [{ path: 'a', change: 'renamed' }] })],
    ['oversized summary', makeReport({ summary: 'x'.repeat(MAX_REPORT_TEXT_LENGTH + 1) })],
    ['non-string blocker', makeReport({ blockers: [42] })],
    ['stand-ins not a list', makeReport({ standIns: 'CRM' })],
    ['empty stand-in', makeReport({ standIns: ['  '] })],
    ['oversized stand-in', makeReport({ standIns: ['x'.repeat(MAX_REPORT_TEXT_LENGTH + 1)] })],
  ])('rejects %s', async (_label, report) => {
    expect(validateExecutionReport(report, await makePlan()).ok).toBe(false);
  });
});

describe('normalizeClaimedPath', () => {
  it.each([
    ['src/a.ts', 'src/a.ts'],
    ['./src/a.ts', 'src/a.ts'],
    ['src\\a.ts', 'src/a.ts'],
    [path.join(WORKSPACE, 'src', 'a.ts'), 'src/a.ts'],
    ['../src/index.ts', null],
    ['src/../../package.json', null],
    ['/etc/passwd', null],
    ['.', null],
  ])('%s -> %s', (claimed, expected) => {
    expect(normalizeClaimedPath(claimed, WORKSPACE)).toBe(expected);
  });
});

describe('reconcile', () => {
  it('is completed only when the claims match the observed changes', async () => {
    const outcome = reconcile(await makePlan(), makeReport(), BOTH, WORKSPACE);
    expect(outcome).toMatchObject({ status: 'completed', completedSteps: ['S1', 'S2'], unfinishedSteps: [] });
  });

  it('does not trust "completed" without observed changes', async () => {
    const outcome = reconcile(await makePlan(), makeReport(), NONE, WORKSPACE);
    expect(outcome.status).toBe('failed');
    expect(outcome.diagnostics.join('\n')).toMatch(/no workspace changes were observed/);
  });

  it('downgrades to partially_completed when a claimed change did not happen', async () => {
    const outcome = reconcile(await makePlan(), makeReport(), { ...NONE, created: ['src/csv.ts'] }, WORKSPACE);
    expect(outcome.status).toBe('partially_completed');
    expect(outcome.diagnostics.join('\n')).toMatch(/tests\/csv\.test\.ts was created, but no change to it was observed/);
  });

  it('flags claims outside the workspace', async () => {
    const report = makeReport({ filesChanged: [...makeReport().filesChanged, { path: '../src/index.ts', change: 'modified' }] });
    const outcome = reconcile(await makePlan(), report, BOTH, WORKSPACE);
    expect(outcome.status).toBe('partially_completed');
    expect(outcome.diagnostics.join('\n')).toMatch(/outside the workspace/);
  });

  it('accepts "modified" for a file observed as created, and notes unreported changes', async () => {
    const report = makeReport({ filesChanged: [{ path: 'src/csv.ts', change: 'modified' }, { path: 'tests/csv.test.ts', change: 'created' }] });
    const outcome = reconcile(await makePlan(), report, { ...BOTH, modified: ['README.md'] }, WORKSPACE);
    expect(outcome.status).toBe('completed');
    expect(outcome.diagnostics.join('\n')).toMatch(/not reported by the provider: README\.md/);
  });

  it('treats unreported steps as unfinished', async () => {
    const report = makeReport({ status: 'partially_completed', steps: [{ stepId: 'S1', status: 'completed', notes: '' }] });
    const outcome = reconcile(await makePlan(), report, BOTH, WORKSPACE);
    expect(outcome).toMatchObject({ status: 'partially_completed', unfinishedSteps: ['S2'] });
  });

  it('is blocked when nothing was done and blockers were reported', async () => {
    const report = makeReport({
      status: 'blocked',
      steps: [{ stepId: 'S1', status: 'blocked', notes: 'needs npm install' }, { stepId: 'S2', status: 'skipped', notes: '' }],
      filesChanged: [],
      blockers: ['A required package is not installed and cannot be installed.'],
    });
    const outcome = reconcile(await makePlan(), report, NONE, WORKSPACE);
    expect(outcome).toMatchObject({ status: 'blocked', blockedSteps: ['S1'], unfinishedSteps: ['S2'] });
  });

  it('is failed when steps failed and nothing changed', async () => {
    const report = makeReport({ status: 'failed', steps: [{ stepId: 'S1', status: 'failed', notes: '' }], filesChanged: [] });
    expect(reconcile(await makePlan(), report, NONE, WORKSPACE).status).toBe('failed');
  });
});

describe('validateExecutionResult (honesty rules)', () => {
  function result(overrides: Readonly<Record<string, unknown>> = {}): unknown {
    return {
      schemaVersion: 1,
      executionId: 'E-20261205-010203040506',
      ticketId: 'T-20261205-a1b2c3d4e5f6',
      status: 'completed',
      provider: 'claude-code',
      planGeneratedBy: 'rule-based',
      startedAt: '2026-12-05T11:00:00.000Z',
      completedAt: '2026-12-05T11:00:00.000Z',
      workspace: WORKSPACE,
      completedSteps: ['S1'],
      failedSteps: [],
      blockedSteps: [],
      unfinishedSteps: [],
      stepReports: [],
      files: { created: ['a.ts'], modified: [], deleted: [] },
      blockers: [],
      diagnostics: [],
      independentValidation: 'not_performed',
      ...overrides,
    };
  }

  it('accepts a consistent completed result', () => {
    expect(validateExecutionResult(result()).ok).toBe(true);
  });

  it('accepts stand-ins as a list of strings and rejects anything else', () => {
    expect(validateExecutionResult(result({ standIns: ['CRM: src/crm-stand-in.ts'] })).ok).toBe(true);
    expect(validateExecutionResult(result({ standIns: [7] })).ok).toBe(false);
    expect(validateExecutionResult(result({ standIns: 'CRM' })).ok).toBe(false);
  });

  it.each([
    ['completed with no observed changes', { files: { created: [], modified: [], deleted: [] } }],
    ['completed with unfinished steps', { unfinishedSteps: ['S2'] }],
    ['completed with an error', { error: { code: 'provider_failed', message: 'x', retryable: false } }],
    ['claims independent validation', { independentValidation: 'passed' }],
    ['bad execution ID', { executionId: '../x' }],
    ['unknown status', { status: 'done' }],
    ['unknown key', { secret: 'x' }],
  ])('rejects %s', (_label, overrides) => {
    expect(validateExecutionResult(result(overrides)).ok).toBe(false);
  });
});
