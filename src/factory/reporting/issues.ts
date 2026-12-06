import { formatFinding } from '../../safety/policy.js';
import type { TicketReport } from '../../types/index.js';
import { MAX_LIST } from './sections.js';

/** The report without the parts derived from it (issues, limitations, overall status) and its identity. */
export type ReportBody = Omit<TicketReport, 'outstandingIssues' | 'limitations' | 'overall' | 'reportId' | 'createdAt' | 'schemaVersion' | 'providerClaimsUsedAsEvidence'>;

/** Everything still open for the ticket, de-duplicated and capped. */
export function issuesFor(report: ReportBody): string[] {
  const { safety, planning, execution, validation, acceptanceCriteria, ticket } = report;
  const issues: string[] = [];
  if (safety.decision === 'blocked' || safety.decision === 'requires_review') {
    issues.push(`Safety: ${safety.summary}`, ...safety.findings.map((f) => `Safety finding: ${formatFinding(f)}`));
  }
  if (safety.reviewAccepted) issues.push('The safety review was accepted manually (--accept-review); the findings above were not resolved by changing the ticket.');
  if (ticket.needsClarification) issues.push('The ticket needs clarification.');
  if (planning.status === 'needs_clarification') issues.push('The plan needs clarification.');
  if (execution.status === 'not_executed') issues.push('The ticket has not been executed.');
  if (execution.status === 'unavailable') issues.push(`The execution result is unavailable${execution.reason ? `: ${execution.reason}` : '.'}`);
  if (execution.error) issues.push(`Execution error (${execution.error.code}): ${execution.error.message}`);
  for (const standIn of execution.standIns ?? []) {
    issues.push(`Uses a local stand-in instead of a real external system (reported by the provider; connect the real system before production): ${standIn}`);
  }
  for (const [label, steps] of [['failed', execution.failedSteps], ['blocked', execution.blockedSteps], ['unfinished', execution.unfinishedSteps]] as const) {
    if (steps.length > 0 && execution.status !== 'not_executed') issues.push(`Plan steps ${label}: ${steps.join(', ')}.`);
  }
  if (execution.executionId !== null && (validation.status === 'not_validated' || validation.status === 'unavailable')) {
    issues.push(`${validation.reason ?? 'Not independently validated.'} Run "factory validate ${ticket.id} --execution ${execution.executionId}".`);
  }
  if (validation.status !== 'not_validated' && validation.status !== 'unavailable' && validation.testExecution === 'disabled') {
    issues.push('Validation ran without test execution (--run-tests), so no acceptance criterion has test evidence.');
  }
  for (const check of validation.checksFailed) issues.push(`Failed check ${check.id}: ${check.message}`);
  for (const error of validation.errors) issues.push(`Validation error: ${error}`);
  for (const c of acceptanceCriteria) {
    if (c.status !== 'passed') issues.push(`${c.id} ${c.status}: ${c.reason}`);
  }
  for (const warning of report.recordWarnings) issues.push(`Record problem: ${warning}`);
  return [...new Set(issues)].slice(0, MAX_LIST);
}

/** What the report cannot show, stated in every report. */
export function limitationsFor(report: Pick<TicketReport, 'safety' | 'usage' | 'validation' | 'execution'>): string[] {
  const out = [
    'Acceptance criteria count as passed only through executed test cases that declare them; a test that declares a criterion but checks the wrong thing still counts.',
    "The execution provider's summary and step claims are reported as claims, never as evidence.",
    'The safety assessment is keyword-based; it is a gate in front of the technical restrictions, not proof that the ticket is safe.',
  ];
  if (report.safety.source === 'assessed_now') {
    out.push('No safety decision was recorded at execution time; the decision shown was assessed now with the current policy.');
  }
  out.push(
    report.usage.execution.status === 'provider_reported'
      ? 'Cost and token figures are as reported by the Claude Code CLI for the execution call (approximate, not verified). Planning cost is not recorded.'
      : 'No cost or token usage was recorded for this execution; none is estimated. Planning cost is not recorded.',
  );
  out.push('Durations are the recorded execution and validation times only; time between stages is not included.');
  return out;
}
