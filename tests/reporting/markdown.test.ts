import { describe, expect, it } from 'vitest';
import { escapeMarkdown, formatDuration, renderReportMarkdown } from '../../src/factory/reporting/markdown.js';
import { generateTicketReport } from '../../src/factory/reporting/service.js';
import type { TicketReport } from '../../src/types/index.js';
import { setupValidation } from '../support/validation.js';
import { reportDeps, reportFixture, validateFixture } from '../support/reporting.js';

const SECTIONS = [
  '## Executive summary',
  '## Ticket details',
  '## Planning',
  '## Safety',
  '## Execution',
  '## Validation',
  '## Acceptance criteria',
  '## Files changed',
  '## Outstanding issues',
  '## Limitations',
  '## Duration and cost',
];

async function build(options: Parameters<typeof reportFixture>[0] = {}, validate = true): Promise<TicketReport> {
  const fixture = await reportFixture(options);
  if (validate) await validateFixture(fixture);
  const result = generateTicketReport(fixture.setup.ticket.id, {}, reportDeps(fixture.storage));
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

describe('renderReportMarkdown', () => {
  it('has every required section, in order', async () => {
    const md = renderReportMarkdown(await build());
    const positions = SECTIONS.map((s) => md.indexOf(`\n${s}\n`));
    expect(positions.every((p) => p > 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(md.startsWith('# Ticket report: Add CSV export\n')).toBe(true);
  });

  it('summarises the status, rule, criteria and files of a completed report', async () => {
    const md = renderReportMarkdown(await build());
    expect(md).toContain('**Overall status: completed**');
    expect(md).toMatch(/Decided by rule R10: /);
    expect(md).toContain('- Acceptance criteria: 2 passed, 0 failed, 0 unverified (of 2)');
    expect(md).toContain('| AC1 | passed |');
    expect(md).toContain('- created `src/csv.js`');
    expect(md).toContain('- Execution duration: 5 min 0 s');
    expect(md).toContain('## Outstanding issues\n\nNone.');
  });

  it('marks unverified criteria and missing data explicitly', async () => {
    const md = renderReportMarkdown(await build({}, false));
    expect(md).toContain('**Overall status: not_verifiable**');
    expect(md).toContain('| AC1 | *unverified* |');
    expect(md).toContain('Validation: not_validated.');
    expect(md).toContain('- Validation duration: not recorded');
    expect(md).toContain('- Execution cost: not recorded (no usage was reported for this execution; nothing is estimated)');
    expect(md).toContain('- Planning cost: not recorded');
    expect(md).toContain('- Validation cost: not applicable');
    expect(md).not.toMatch(/\$\d/);
  });

  it('shows provider-reported cost as approximate, and missing token counts as not recorded', async () => {
    const md = renderReportMarkdown(await build({ executionOverrides: { usage: { source: 'provider_reported', costUsd: 0.0421, outputTokens: 1234 } } }));
    expect(md).toContain('- Execution cost: $0.0421 (reported by the Claude Code CLI; approximate, not verified)');
    expect(md).toContain('- Execution tokens: input not recorded, output 1,234, cache read not recorded, cache creation not recorded');
    expect(md).toContain('- Execution turns: not recorded');
  });

  it('labels the provider summary as a claim', async () => {
    const md = renderReportMarkdown(await build());
    expect(md).toContain("- Provider's summary (a claim, not evidence): Claude says everything works perfectly");
  });

  it('escapes ticket text so it cannot add headings, links, HTML or table cells', async () => {
    const setup = await setupValidation();
    const title = '# Done! [click](http://x) <script>alert(1)</script> | x';
    const ticket = { ...setup.ticket, title, description: 'Text with ``` fences ```` inside\n## Fake heading' };
    const fixture = await reportFixture({ setup: { ...setup, ticket } });
    const result = generateTicketReport(ticket.id, {}, reportDeps(fixture.storage));
    if (!result.ok) throw new Error(result.error.message);
    const md = renderReportMarkdown(result.value);
    expect(md).toContain('# Ticket report: \\# Done\\! \\[click\\](http://x) \\<script\\>alert(1)\\</script\\> \\| x');
    expect(md).not.toContain('<script>');
    // The description is fenced with more backticks than it contains, so its "## Fake heading" stays inside.
    expect(md).toContain('`````text\nText with ``` fences ```` inside\n## Fake heading\n`````');
  });
});

describe('Markdown helpers', () => {
  it('escapeMarkdown escapes markup and keeps text on one line', () => {
    expect(escapeMarkdown('a*b_c`d\n|e')).toBe('a\\*b\\_c\\`d \\|e');
  });

  it('formatDuration', () => {
    expect(formatDuration(null)).toBe('not recorded');
    expect(formatDuration(93)).toBe('93 ms');
    expect(formatDuration(16_000)).toBe('16 s');
    expect(formatDuration(125_000)).toBe('2 min 5 s');
  });
});

describe('JSON output', () => {
  it('round-trips through JSON with explicit nulls for missing values', async () => {
    const r = await build({}, false);
    const parsed = JSON.parse(JSON.stringify(r, null, 2)) as TicketReport;
    expect(parsed).toEqual(r);
    expect(parsed.validation.validationId).toBeNull();
    expect(parsed.duration.validationMs).toBeNull();
    expect(parsed.usage.execution).toEqual({ status: 'not_recorded' });
    expect(parsed.providerClaimsUsedAsEvidence).toBe(false);
  });
});
