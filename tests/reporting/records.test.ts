import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { usageFrom } from '../../src/adapters/claude-code/executor.js';
import { parseEnvelope } from '../../src/adapters/claude-code/response.js';
import { sanitizeUsage } from '../../src/factory/execution/service.js';
import { validateExecutionResult } from '../../src/factory/execution/validation.js';
import { createReportIdGenerator, isReportId } from '../../src/factory/reporting/id.js';
import { renderReportMarkdown } from '../../src/factory/reporting/markdown.js';
import { generateTicketReport } from '../../src/factory/reporting/service.js';
import { selectDefaultExecution } from '../../src/factory/runs/select.js';
import type { ExecutionResult, TicketReport } from '../../src/types/index.js';
import { fixedClock, sequenceRandom } from '../support/fakes.js';
import { claudeResult } from '../support/process.js';
import { REPORT_ID, RUNS, reportDeps, reportFixture, validateFixture } from '../support/reporting.js';
import { EXEC_ID } from '../support/validation.js';

describe('report IDs', () => {
  it('generates RPT-<date>-<12 hex> IDs', () => {
    const next = createReportIdGenerator({ clock: fixedClock('2026-12-05T00:00:00.000Z'), random: sequenceRandom([1, 2, 3, 4, 5, 0xff]) });
    expect(next()).toBe('RPT-20261205-0102030405ff');
  });

  it.each(['RPT-20261205-aabbccddeeff'])('accepts %s', (id) => expect(isReportId(id)).toBe(true));
  it.each(['RPT-20261205-AABBCCDDEEFF', '../RPT-20261205-aabbccddeeff', 'T-20261205-aabbccddeeff', 'RPT-20261205-aabbccddeeff.json', 7])(
    'rejects %j',
    (id) => expect(isReportId(id)).toBe(false),
  );
});

describe('selectDefaultExecution', () => {
  const ex = (id: string, changed: boolean) =>
    ({ executionId: id, files: { created: changed ? ['a.js'] : [], modified: [], deleted: [] } }) as unknown as ExecutionResult;

  it('picks the newest execution that changed files', () => {
    const newest = ex('E-3', false);
    const changed = ex('E-2', true);
    expect(selectDefaultExecution([newest, changed, ex('E-1', true)])).toEqual({ execution: changed, skippedNewer: true });
  });

  it('falls back to the newest when none changed files, and handles none', () => {
    const newest = ex('E-2', false);
    expect(selectDefaultExecution([newest, ex('E-1', false)])).toEqual({ execution: newest, skippedNewer: false });
    expect(selectDefaultExecution([])).toEqual({ execution: undefined, skippedNewer: false });
  });
});

describe('RunsRepository: reports and validation reports', () => {
  async function completed(): Promise<{ fixture: Awaited<ReturnType<typeof reportFixture>>; report: TicketReport }> {
    const fixture = await reportFixture();
    await validateFixture(fixture);
    const result = generateTicketReport(fixture.setup.ticket.id, {}, reportDeps(fixture.storage));
    if (!result.ok) throw new Error(result.error.message);
    return { fixture, report: result.value };
  }

  it('saves a report as JSON and Markdown in the runs directory, never overwriting', async () => {
    const { fixture, report } = await completed();
    const markdown = renderReportMarkdown(report);
    const saved = fixture.runs.saveReport(report, markdown);
    expect(saved).toEqual({ ok: true, value: { json: path.join(RUNS, `${REPORT_ID}.json`), markdown: path.join(RUNS, `${REPORT_ID}.md`) } });
    expect(JSON.parse(fixture.storage.files.get(path.join(RUNS, `${REPORT_ID}.json`)) ?? '')).toEqual(report);
    expect(fixture.storage.files.get(path.join(RUNS, `${REPORT_ID}.md`))).toBe(markdown);
    expect(fixture.runs.saveReport(report, markdown)).toMatchObject({ ok: false, error: { code: 'exists' } });
  });

  it('refuses to save a report whose ID is not a report ID (no path traversal)', async () => {
    const { fixture, report } = await completed();
    const before = new Map(fixture.storage.files);
    expect(fixture.runs.saveReport({ ...report, reportId: '../../src/evil' }, 'x')).toMatchObject({ ok: false, error: { code: 'invalid_id' } });
    expect(fixture.storage.files).toEqual(before);
  });

  it('getValidationResult validates IDs, JSON and the stored ID', async () => {
    const fixture = await reportFixture();
    const validation = await validateFixture(fixture);
    expect(fixture.runs.getValidationResult(validation.validationId)).toMatchObject({ ok: true, value: { validationId: validation.validationId } });
    expect(fixture.runs.getValidationResult('../x')).toMatchObject({ ok: false, error: { code: 'invalid_id' } });
    expect(fixture.runs.getValidationResult('V-20261205-ffffffffffff')).toMatchObject({ ok: false, error: { code: 'not_found' } });
    fixture.storage.seed(path.join(RUNS, 'V-20261205-eeeeeeeeeeee.json'), JSON.stringify(validation));
    expect(fixture.runs.getValidationResult('V-20261205-eeeeeeeeeeee')).toMatchObject({ ok: false, error: { code: 'corrupt' } });
  });

  it('findValidations returns the ticket\'s validations newest first and reports unreadable files', async () => {
    const fixture = await reportFixture();
    const older = await validateFixture(fixture, { idBytes: [9, 9, 9, 9, 9, 9], at: '2026-12-05T12:00:00.000Z' });
    const newer = await validateFixture(fixture, { idBytes: [1, 1, 1, 1, 1, 1], at: '2026-12-05T12:30:00.000Z' });
    fixture.storage.seed(path.join(RUNS, 'V-20261205-cccccccccccc.json'), 'nope');
    const found = fixture.runs.findValidations(fixture.setup.ticket.id);
    expect(found.ok).toBe(true);
    if (!found.ok) return;
    expect(found.value.validations.map((v) => v.validationId)).toEqual([newer.validationId, older.validationId]);
    expect(found.value.skipped).toEqual([{ file: 'V-20261205-cccccccccccc.json', reason: 'V-20261205-cccccccccccc.json is not valid JSON.' }]);
    expect(fixture.runs.findValidations('T-20261205-ffffffffffff')).toMatchObject({ ok: true, value: { validations: [] } });
    // Execution listing ignores validation and report files.
    const executions = fixture.runs.findExecutions(fixture.setup.ticket.id);
    expect(executions).toMatchObject({ ok: true, value: { skipped: [] } });
    if (executions.ok) expect(executions.value.executions.map((e) => e.executionId)).toEqual([EXEC_ID]);
  });
});

function envelopeOf(stdout: string) {
  const envelope = parseEnvelope(stdout);
  if (envelope === undefined) throw new Error('no envelope');
  return envelope;
}

describe('provider-reported usage', () => {
  it('parses token counts and cost from the Claude Code envelope', () => {
    const envelope = envelopeOf(claudeResult({}, { usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 40 } }));
    expect(usageFrom(envelope)).toEqual({
      source: 'provider_reported',
      costUsd: 0.0421,
      numTurns: 2,
      inputTokens: 10,
      outputTokens: 20,
      cacheReadInputTokens: 30,
      cacheCreationInputTokens: 40,
    });
  });

  it('ignores malformed counts and returns nothing when nothing was reported', () => {
    const envelope = envelopeOf(claudeResult({}, { total_cost_usd: undefined, num_turns: undefined, usage: { input_tokens: -1, output_tokens: 1.5, cache_read_input_tokens: '7' } }));
    expect(usageFrom(envelope)).toBeUndefined();
  });

  it('sanitizeUsage keeps only plausible numbers', () => {
    expect(sanitizeUsage(undefined)).toBeUndefined();
    expect(sanitizeUsage({ costUsd: Number.NaN, inputTokens: -3 })).toBeUndefined();
    expect(sanitizeUsage({ source: 'made up', costUsd: 0.5, inputTokens: 12, outputTokens: 2.5, numTurns: 1e15, extra: 1 })).toEqual({
      source: 'provider_reported',
      costUsd: 0.5,
      inputTokens: 12,
    });
    expect(sanitizeUsage({ costUsd: 5e6 })).toBeUndefined();
  });

  it('execution results accept well-formed usage and reject the rest', async () => {
    const fixture = await reportFixture();
    const base = fixture.setup.execution;
    expect(validateExecutionResult({ ...base, usage: { source: 'provider_reported', costUsd: 0.1, inputTokens: 5 } }).ok).toBe(true);
    for (const usage of [
      { source: 'estimated', costUsd: 0.1 },
      { source: 'provider_reported', costUsd: -1 },
      { source: 'provider_reported', inputTokens: 1.5 },
      { source: 'provider_reported', surprise: 1 },
      'cheap',
    ]) {
      expect(validateExecutionResult({ ...base, usage }).ok, JSON.stringify(usage)).toBe(false);
    }
  });
});
