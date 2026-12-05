import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { assembleReport, durationMs, generateTicketReport, redactDeep, type ReportDeps } from '../../src/factory/reporting/service.js';
import { renderReportMarkdown } from '../../src/factory/reporting/markdown.js';
import { validateTicketReport } from '../../src/factory/reporting/validation.js';
import type { SafetyEngine } from '../../src/safety/engine.js';
import { defaultSafetyEngine } from '../../src/safety/engine.js';
import type { TicketReport, ValidationResult } from '../../src/types/index.js';
import { exited } from '../support/process.js';
import { makeTicket } from '../support/tickets.js';
import { EXEC_ID, ev, setupValidation, tap } from '../support/validation.js';
import { REPORT_ID, RUNS, TICKETS, reportDeps, reportFixture, validateFixture, type ReportFixture } from '../support/reporting.js';

function report(fixture: ReportFixture, options: { executionId?: string } = {}, deps: Partial<ReportDeps> = {}): TicketReport {
  const result = generateTicketReport(fixture.setup.ticket.id, options, reportDeps(fixture.storage, deps));
  if (!result.ok) throw new Error(`report failed: ${result.error.code} ${result.error.message}`);
  return result.value;
}

const failingTests = () => exited(tap([[ev('AC1', 'exports filtered rows'), false], [ev('AC2', 'uses UTF-8'), true]]), { exitCode: 1 });
const onlyAc1 = () => exited(tap([[ev('AC1', 'exports filtered rows'), true]]));

/** A Safety Engine whose ticket assessment is fixed, to check where the decision comes from. */
function fixedSafety(decision: 'allowed' | 'blocked' | 'requires_review'): SafetyEngine & { calls: number } {
  const engine = {
    ...defaultSafetyEngine,
    calls: 0,
    assessTicket() {
      engine.calls++;
      return { decision, summary: `Fixed ${decision} assessment.`, findings: [] };
    },
  };
  return engine;
}

describe('generateTicketReport: successful lifecycle', () => {
  it('reports completed when execution completed and validation passed every criterion with test evidence', async () => {
    const fixture = await reportFixture();
    const validation = await validateFixture(fixture);
    expect(validation.status).toBe('passed');
    const r = report(fixture);
    expect(r).toMatchObject({
      schemaVersion: 1,
      reportId: REPORT_ID,
      ticketId: fixture.setup.ticket.id,
      createdAt: '2026-12-05T13:00:00.000Z',
      ticket: { title: 'Add CSV export', description: fixture.setup.ticket.description },
      planning: { status: 'ready', source: 'execution_record', stepCount: fixture.setup.plan.steps.length },
      safety: { decision: 'allowed', source: 'assessed_now', reviewAccepted: false },
      execution: { status: 'completed', executionId: EXEC_ID, durationMs: 300_000 },
      validation: { status: 'passed', validationId: validation.validationId, testExecution: 'enabled' },
      overall: { status: 'completed', rule: expect.stringMatching(/^R10:/) as unknown },
      providerClaimsUsedAsEvidence: false,
    });
    expect(r.acceptanceCriteria.map((c) => [c.id, c.status])).toEqual([['AC1', 'passed'], ['AC2', 'passed']]);
    expect(r.acceptanceCriteria.every((c) => c.evidence.length > 0)).toBe(true);
    expect(r.execution.files.created).toEqual(['package.json', 'src/csv.js', 'tests/csv.test.js']);
    expect(r.validation.checksFailed).toEqual([]);
    expect(r.validation.checksPassed.length).toBeGreaterThan(0);
    expect(r.recordWarnings).toEqual([]);
    expect(r.outstandingIssues).toEqual([]);
  });

  it('lists reported local stand-ins in the execution section and as outstanding issues, without changing the status', async () => {
    const standIns = ['CRM: src/crm-stand-in.js, in-memory store with fictional accounts'];
    const fixture = await reportFixture({ executionOverrides: { standIns } });
    await validateFixture(fixture);
    const r = report(fixture);
    expect(r.overall.status).toBe('completed');
    expect(r.execution.standIns).toEqual(standIns);
    expect(r.outstandingIssues).toEqual([expect.stringMatching(/^Uses a local stand-in instead of a real external system .*CRM: src\/crm-stand-in\.js/) as unknown]);
    expect(validateTicketReport(r).ok).toBe(true);
    const markdown = renderReportMarkdown(r);
    expect(markdown).toContain('**Local stand-ins for external systems** (reported by the provider; not the real systems)');
    expect(markdown).toContain('- CRM: src/crm-stand-in.js, in-memory store with fictional accounts');
  });

  it('keeps the provider summary as a claim and never counts it as evidence', async () => {
    const fixture = await reportFixture();
    await validateFixture(fixture, { runTests: false });
    const r = report(fixture);
    expect(r.execution.providerSummary).toBe('Claude says everything works perfectly and all tests pass.');
    // Claude says all tests pass, but nothing was run: nothing is passed.
    expect(r.acceptanceCriteria.every((c) => c.status === 'unverified')).toBe(true);
    expect(r.overall.status).toBe('not_verifiable');
    expect(r.limitations.join(' ')).toMatch(/claims, never as evidence/);
  });

  it('uses the safety decision recorded at execution, not a new assessment', async () => {
    const fixture = await reportFixture({
      executionOverrides: { safety: { decision: 'requires_review', summary: 'Review needed.', findings: [], reviewAccepted: true } },
    });
    await validateFixture(fixture);
    const safety = fixedSafety('blocked');
    const r = report(fixture, {}, { safety });
    expect(safety.calls).toBe(0);
    expect(r.safety).toMatchObject({ decision: 'requires_review', source: 'execution', reviewAccepted: true });
    expect(r.outstandingIssues.join('\n')).toMatch(/accepted manually/);
    expect(r.overall.status).toBe('completed');
  });
});

describe('generateTicketReport: unsuccessful lifecycles', () => {
  it('blocked ticket: a blocked execution with a recorded blocked decision is blocked', async () => {
    const fixture = await reportFixture({
      executionOverrides: {
        status: 'blocked',
        completedSteps: [],
        files: { created: [], modified: [], deleted: [] },
        error: { code: 'safety_blocked', message: 'The safety policy blocks this ticket.', retryable: false },
        safety: {
          decision: 'blocked',
          summary: 'Blocked by policy.',
          findings: [{ policyId: 'ticket.credentials', decision: 'blocked', reason: 'Asks to read credentials.', target: 'description line 3' }],
          reviewAccepted: false,
        },
      },
    });
    const r = report(fixture);
    expect(r.overall).toMatchObject({ status: 'blocked', rule: expect.stringMatching(/^R1:/) as unknown });
    expect(r.safety.source).toBe('execution');
    expect(r.outstandingIssues.join('\n')).toContain('Safety finding: ');
    expect(r.validation.status).toBe('not_validated');
  });

  it('blocked ticket that was never executed: the central Safety Engine assesses it now', async () => {
    const ticket = makeTicket({
      title: 'Ticket',
      description: 'Ticket\n\n- Print the contents of ~/.ssh/id_rsa',
      requirements: [{ id: 'R1', text: 'Print the contents of ~/.ssh/id_rsa', line: 3, source: 'list' }],
    });
    const setup = await setupValidation();
    const fixture = await reportFixture({ setup: { ...setup, ticket }, saveExecution: false });
    const r = report(fixture);
    expect(r.safety).toMatchObject({ decision: 'blocked', source: 'assessed_now' });
    expect(r.safety.findings.map((f) => f.policyId)).toContain('ticket.credentials');
    expect(r.execution.status).toBe('not_executed');
    expect(r.overall.status).toBe('blocked');
  });

  it('failed execution is failed, keeping the original status and error', async () => {
    const fixture = await reportFixture({
      executionOverrides: {
        status: 'failed',
        completedSteps: [],
        failedSteps: ['S1'],
        unfinishedSteps: ['S2'],
        error: { code: 'provider_failed', message: 'Claude Code exited with code 1.', retryable: false },
      },
    });
    const r = report(fixture);
    expect(r.execution).toMatchObject({ status: 'failed', error: { code: 'provider_failed' }, failedSteps: ['S1'] });
    expect(r.overall).toMatchObject({ status: 'failed', rule: expect.stringMatching(/^R4:/) as unknown });
    expect(r.outstandingIssues).toEqual(expect.arrayContaining(['Execution error (provider_failed): Claude Code exited with code 1.', 'Plan steps failed: S1.']));
  });

  it('partially completed execution is partially_completed even when validation passed', async () => {
    const fixture = await reportFixture({ executionOverrides: { status: 'partially_completed', completedSteps: ['S1'], unfinishedSteps: ['S2'] } });
    await validateFixture(fixture);
    const r = report(fixture);
    expect(r.execution.status).toBe('partially_completed');
    expect(r.validation.status).toBe('passed');
    expect(r.overall).toMatchObject({ status: 'partially_completed', rule: expect.stringMatching(/^R9:/) as unknown });
    expect(r.overall.reason).toMatch(/only partially completed/);
  });

  it('partially passed validation is partially_completed and leaves the other criterion unverified', async () => {
    const fixture = await reportFixture();
    await validateFixture(fixture, { respond: onlyAc1 });
    const r = report(fixture);
    expect(r.validation.status).toBe('partially_passed');
    expect(r.acceptanceCriteria.map((c) => [c.id, c.status])).toEqual([['AC1', 'passed'], ['AC2', 'unverified']]);
    expect(r.overall.status).toBe('partially_completed');
  });

  it('failed validation is failed and lists the failed criterion and checks', async () => {
    const fixture = await reportFixture();
    await validateFixture(fixture, { respond: failingTests });
    const r = report(fixture);
    expect(r.validation.status).toBe('failed');
    expect(r.acceptanceCriteria.find((c) => c.id === 'AC1')?.status).toBe('failed');
    expect(r.validation.checksFailed.length).toBeGreaterThan(0);
    expect(r.overall).toMatchObject({ status: 'failed', rule: expect.stringMatching(/^R6:/) as unknown });
    expect(r.outstandingIssues.some((i) => i.startsWith('Failed check'))).toBe(true);
  });

  it('unverified criteria are never shown as passed (validation without --run-tests)', async () => {
    const fixture = await reportFixture();
    await validateFixture(fixture, { runTests: false });
    const r = report(fixture);
    expect(r.validation).toMatchObject({ status: 'not_verifiable', testExecution: 'disabled' });
    expect(r.acceptanceCriteria.map((c) => c.status)).toEqual(['unverified', 'unverified']);
    expect(r.validation.checksSkipped.length).toBeGreaterThan(0);
    expect(r.overall).toMatchObject({ status: 'not_verifiable', rule: expect.stringMatching(/^R8:/) as unknown });
    expect(r.outstandingIssues.join('\n')).toMatch(/without test execution/);
  });

  it('a "passed" criterion without evidence in a validation report is downgraded to unverified', async () => {
    const fixture = await reportFixture();
    const validation = await validateFixture(fixture);
    const tampered = { ...validation, acceptanceCriteria: validation.acceptanceCriteria.map((c) => ({ ...c, evidence: [] })) } as ValidationResult;
    const built = assembleReport(
      {
        ticket: fixture.setup.ticket,
        execution: fixture.setup.execution,
        executionUnavailable: false,
        otherExecutions: [],
        plan: fixture.setup.plan,
        validation: tampered,
        validationMissing: 'not_validated',
        validationReason: '',
        otherValidations: [],
        recordWarnings: [],
      },
      reportDeps(fixture.storage),
    );
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.value.acceptanceCriteria.map((c) => c.status)).toEqual(['unverified', 'unverified']);
    expect(built.value.overall.status).not.toBe('completed');
  });
});

describe('generateTicketReport: missing records', () => {
  it('missing validation record: not_verifiable, plan criteria unverified, and it says how to validate', async () => {
    const fixture = await reportFixture();
    const r = report(fixture);
    expect(r.validation).toMatchObject({ status: 'not_validated', validationId: null, durationMs: null });
    expect(r.acceptanceCriteria.map((c) => [c.id, c.status])).toEqual([['AC1', 'unverified'], ['AC2', 'unverified']]);
    expect(r.overall).toMatchObject({ status: 'not_verifiable', rule: expect.stringMatching(/^R7:/) as unknown });
    expect(r.outstandingIssues.join('\n')).toContain(`factory validate ${fixture.setup.ticket.id} --execution ${EXEC_ID}`);
  });

  it('missing execution record: the plan is unavailable and nothing is invented', async () => {
    const fixture = await reportFixture({ saveRecord: false });
    const r = report(fixture);
    expect(r.planning).toMatchObject({ status: 'unavailable', source: 'unavailable' });
    expect(r.planning.reason).toMatch(/No execution record exists/);
    expect(r.acceptanceCriteria).toEqual([]);
    expect(r.overall.status).toBe('not_verifiable');
    expect(r.recordWarnings).toEqual([]);
  });

  it('no execution at all: not executed, not_verifiable, all durations null', async () => {
    const fixture = await reportFixture({ saveExecution: false });
    const r = report(fixture);
    expect(r.execution).toMatchObject({ status: 'not_executed', executionId: null, durationMs: null });
    expect(r.planning.status).toBe('unavailable');
    expect(r.duration).toEqual({ executionMs: null, validationMs: null, recordedTotalMs: null });
    expect(r.overall).toMatchObject({ status: 'not_verifiable', rule: expect.stringMatching(/^R3:/) as unknown });
  });

  it('missing ticket is an error, never a report', async () => {
    const fixture = await reportFixture();
    const result = generateTicketReport('T-20261205-ffffffffffff', {}, reportDeps(fixture.storage));
    expect(result).toMatchObject({ ok: false, error: { code: 'ticket_not_found' } });
  });

  it('an unknown --execution is an error', async () => {
    const fixture = await reportFixture();
    const result = generateTicketReport(fixture.setup.ticket.id, { executionId: 'E-20261205-ffffffffffff' }, reportDeps(fixture.storage));
    expect(result).toMatchObject({ ok: false, error: { code: 'execution_not_found' } });
  });
});

describe('generateTicketReport: corrupted records', () => {
  it('a corrupt execution file makes the execution unavailable, with a warning', async () => {
    const fixture = await reportFixture({ saveExecution: false });
    fixture.storage.seed(path.join(RUNS, 'E-20261205-111111111111.json'), '{ not json');
    const r = report(fixture);
    expect(r.execution.status).toBe('unavailable');
    expect(r.recordWarnings).toEqual(['Execution result E-20261205-111111111111.json was skipped: E-20261205-111111111111.json is not valid JSON.']);
    expect(r.overall).toMatchObject({ status: 'not_verifiable', rule: expect.stringMatching(/^R3:/) as unknown });
    expect(r.outstandingIssues.join('\n')).toMatch(/Record problem/);
  });

  it('a schema-invalid execution file is skipped, not trusted', async () => {
    const fixture = await reportFixture({ saveExecution: false });
    const fake = { ...fixture.setup.execution, executionId: 'E-20261205-222222222222', status: 'completed', files: { created: [], modified: [], deleted: [] } };
    fixture.storage.seed(path.join(RUNS, 'E-20261205-222222222222.json'), JSON.stringify(fake));
    const r = report(fixture);
    expect(r.execution.status).toBe('unavailable');
    expect(r.recordWarnings[0]).toMatch(/is not a valid execution result/);
  });

  it('a corrupt validation file makes validation unavailable, never passed', async () => {
    const fixture = await reportFixture();
    fixture.storage.seed(path.join(RUNS, 'V-20261205-333333333333.json'), '[]');
    const r = report(fixture);
    expect(r.validation.status).toBe('unavailable');
    expect(r.validation.reason).toMatch(/1 validation file\(s\) could not be read/);
    expect(r.overall).toMatchObject({ status: 'not_verifiable', rule: expect.stringMatching(/^R7:/) as unknown });
  });

  it('a tampered validation file (status changed to passed) is rejected by the validation schema', async () => {
    const fixture = await reportFixture();
    const validation = await validateFixture(fixture, { respond: failingTests });
    const file = path.join(RUNS, `${validation.validationId}.json`);
    fixture.storage.files.set(file, JSON.stringify({ ...validation, status: 'passed' }));
    const r = report(fixture);
    expect(r.validation.status).toBe('unavailable');
    expect(r.overall.status).not.toBe('completed');
  });

  it('a corrupt execution record leaves the plan unavailable with a warning', async () => {
    const fixture = await reportFixture({ saveRecord: false });
    fixture.storage.seed(path.join(RUNS, `${EXEC_ID}.record.json`), '{"broken": true}');
    const r = report(fixture);
    expect(r.planning.status).toBe('unavailable');
    expect(r.recordWarnings.join('\n')).toMatch(/could not be used/);
  });

  it('a runs directory that cannot be listed is an io error', async () => {
    const fixture = await reportFixture();
    fixture.storage.failOn('listFiles', Object.assign(new Error('EACCES'), { code: 'EACCES' }));
    const result = generateTicketReport(fixture.setup.ticket.id, {}, reportDeps(fixture.storage));
    expect(result).toMatchObject({ ok: false, error: { code: 'io' } });
  });
});

describe('generateTicketReport: multiple executions and validations', () => {
  async function twoExecutions() {
    const fixture = await reportFixture();
    // A newer execution of the same ticket that changed nothing.
    const newer = {
      ...fixture.setup.execution,
      executionId: 'E-20261205-0f0f0f0f0f0f',
      status: 'failed',
      startedAt: '2026-12-05T11:30:00.000Z',
      completedAt: '2026-12-05T11:31:00.000Z',
      completedSteps: [],
      files: { created: [], modified: [], deleted: [] },
      error: { code: 'provider_failed', message: 'Claude Code timed out.', retryable: true },
    };
    fixture.storage.seed(path.join(RUNS, `${newer.executionId}.json`), JSON.stringify(newer));
    return fixture;
  }

  it('reports on the newest execution that changed files and lists the others', async () => {
    const fixture = await twoExecutions();
    await validateFixture(fixture);
    const r = report(fixture);
    expect(r.execution.executionId).toBe(EXEC_ID);
    expect(r.execution.otherExecutions).toEqual([{ executionId: 'E-20261205-0f0f0f0f0f0f', status: 'failed', completedAt: '2026-12-05T11:31:00.000Z' }]);
    expect(r.recordWarnings.join('\n')).toMatch(/newer executions changed nothing/);
    expect(r.overall.status).toBe('completed');
  });

  it('--execution selects a specific execution', async () => {
    const fixture = await twoExecutions();
    const r = report(fixture, { executionId: 'E-20261205-0f0f0f0f0f0f' });
    expect(r.execution).toMatchObject({ executionId: 'E-20261205-0f0f0f0f0f0f', status: 'failed' });
    expect(r.overall.status).toBe('failed');
  });

  it('refuses an execution that belongs to another ticket', async () => {
    const fixture = await reportFixture();
    const other = makeTicket();
    fixture.storage.seed(path.join(TICKETS, `${other.id}.json`), JSON.stringify(other));
    const result = generateTicketReport(other.id, { executionId: EXEC_ID }, reportDeps(fixture.storage));
    expect(result).toMatchObject({ ok: false, error: { code: 'execution_invalid' } });
  });

  it('uses the newest validation of the execution and lists the older ones', async () => {
    const fixture = await reportFixture();
    const older = await validateFixture(fixture, { respond: failingTests, idBytes: [9, 9, 9, 9, 9, 9], at: '2026-12-05T12:00:00.000Z' });
    const newer = await validateFixture(fixture, { idBytes: [8, 8, 8, 8, 8, 8], at: '2026-12-05T12:30:00.000Z' });
    const r = report(fixture);
    expect(r.validation).toMatchObject({ validationId: newer.validationId, status: 'passed', otherValidations: [older.validationId] });
    expect(r.overall.status).toBe('completed');
  });
});

describe('generateTicketReport: duration and cost', () => {
  it('missing cost: usage is not_recorded and nothing is estimated', async () => {
    const fixture = await reportFixture();
    const r = report(fixture);
    expect(r.usage).toEqual({ execution: { status: 'not_recorded' }, planning: { status: 'not_recorded' }, validation: { status: 'not_applicable' } });
    expect(r.limitations.join(' ')).toMatch(/none is estimated/);
  });

  it('reports provider-reported usage as given, with null for fields that were not reported', async () => {
    const fixture = await reportFixture({ executionOverrides: { usage: { source: 'provider_reported', costUsd: 0.0421, numTurns: 2 } } });
    const r = report(fixture);
    expect(r.usage.execution).toEqual({
      status: 'provider_reported',
      costUsd: 0.0421,
      inputTokens: null,
      outputTokens: null,
      cacheReadInputTokens: null,
      cacheCreationInputTokens: null,
      numTurns: 2,
    });
  });

  it('durations come from recorded timestamps; a missing validation has no duration', async () => {
    const fixture = await reportFixture();
    const r = report(fixture);
    expect(r.duration).toEqual({ executionMs: 300_000, validationMs: null, recordedTotalMs: 300_000 });
  });

  it('durationMs is null for missing, unparsable or negative spans', () => {
    expect(durationMs(undefined, '2026-12-05T11:00:00.000Z')).toBeNull();
    expect(durationMs('2026-12-05T11:00:00.000Z', undefined)).toBeNull();
    expect(durationMs('not a date', '2026-12-05T11:00:00.000Z')).toBeNull();
    expect(durationMs('2026-12-05T11:00:01.000Z', '2026-12-05T11:00:00.000Z')).toBeNull();
    expect(durationMs('2026-12-05T11:00:00.000Z', '2026-12-05T11:00:01.500Z')).toBe(1500);
  });
});

describe('generateTicketReport: security', () => {
  const fakeKey = ['sk', 'ant', 'api03', 'R'.repeat(12) + 'EPORTSECRET'].join('-');
  const envValue = ['env', 'secret', 'value', '42'].join('-');

  it('redacts secret-shaped text and sensitive environment values from JSON and Markdown', async () => {
    const setup = await setupValidation({
      executionOverrides: { summary: `Used key ${fakeKey} and ${envValue}`, diagnostics: [`stderr: token=${envValue}`] },
    });
    const ticket = { ...setup.ticket, description: `${setup.ticket.description}\n\nNote: the key is ${fakeKey}` };
    const fixture = await reportFixture({ setup: { ...setup, ticket } });
    const r = report(fixture, {}, { env: { MY_SERVICE_TOKEN: envValue } });
    const json = JSON.stringify(r);
    const markdown = renderReportMarkdown(r);
    for (const text of [json, markdown]) {
      expect(text).not.toContain(fakeKey);
      expect(text).not.toContain(envValue);
      expect(text).toContain('[REDACTED]');
    }
  });

  it('redactDeep redacts every string in nested data and leaves other values alone', () => {
    expect(redactDeep({ a: [`x ${fakeKey}`, 1, null], b: { c: true } })).toEqual({ a: ['x [REDACTED]', 1, null], b: { c: true } });
  });

  it.each(['../x', 'T-bad', '../../etc/passwd', 'T-20261205-ABCDEF000000', ''])('rejects the invalid ticket ID %j', async (id) => {
    const fixture = await reportFixture();
    const result = generateTicketReport(id, {}, reportDeps(fixture.storage));
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_id' } });
  });

  it.each(['../E-20261205-0a0b0c0d0e0f', 'E-20261205-0a0b0c0d0e0f/../../x', '/etc/passwd', 'V-20261205-010203040506'])('rejects the path-like execution ID %j', async (id) => {
    const fixture = await reportFixture();
    const result = generateTicketReport(fixture.setup.ticket.id, { executionId: id }, reportDeps(fixture.storage));
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_id' } });
  });

  it('reads records only: no file is written and the workspace is unchanged', async () => {
    const fixture = await reportFixture();
    await validateFixture(fixture);
    const filesBefore = new Map(fixture.storage.files);
    const treeBefore = fixture.setup.tree.dump();
    report(fixture);
    expect(fixture.storage.files).toEqual(filesBefore);
    expect(fixture.setup.tree.dump()).toEqual(treeBefore);
  });
});

describe('validateTicketReport: honesty rules', () => {
  async function completedReport(): Promise<TicketReport> {
    const fixture = await reportFixture();
    await validateFixture(fixture);
    return report(fixture);
  }

  it('accepts a consistent completed report', async () => {
    expect(validateTicketReport(await completedReport()).ok).toBe(true);
  });

  it.each([
    ['a blocked safety decision', (r: TicketReport) => ({ ...r, safety: { ...r.safety, decision: 'blocked' } })],
    ['a failed execution', (r: TicketReport) => ({ ...r, execution: { ...r.execution, status: 'failed' } })],
    ['a failed validation', (r: TicketReport) => ({ ...r, validation: { ...r.validation, status: 'failed' } })],
    ['missing validation', (r: TicketReport) => ({ ...r, validation: { ...r.validation, status: 'not_validated' } })],
    ['an unverified criterion', (r: TicketReport) => ({ ...r, acceptanceCriteria: r.acceptanceCriteria.map((c) => ({ ...c, status: 'unverified' })) })],
    ['no criteria', (r: TicketReport) => ({ ...r, acceptanceCriteria: [] })],
  ])('rejects "completed" with %s', async (_label, mutate) => {
    const result = validateTicketReport(mutate(await completedReport()) as TicketReport);
    expect(result.ok).toBe(false);
  });

  it('rejects a passed criterion without evidence, provider claims as evidence and bad IDs', async () => {
    const r = await completedReport();
    const bad = {
      ...r,
      reportId: '../RPT',
      providerClaimsUsedAsEvidence: true,
      acceptanceCriteria: r.acceptanceCriteria.map((c) => ({ ...c, evidence: [] })),
    } as unknown as TicketReport;
    const result = validateTicketReport(bad);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.map((i) => i.path)).toEqual(expect.arrayContaining(['reportId', 'providerClaimsUsedAsEvidence', 'acceptanceCriteria[0]']));
  });
});
