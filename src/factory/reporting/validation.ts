import { OVERALL_STATUSES, REPORT_SCHEMA_VERSION, type Result, type TicketReport, type ValidationIssue } from '../../types/index.js';
import { isTicketId } from '../tickets/id.js';
import { isReportId } from './id.js';

/**
 * Checks a report before it is saved or printed: its identity, and the
 * honesty rules that must hold whatever the records say.
 * - "completed" needs a non-blocked safety decision, a completed execution,
 *   a passed validation and every acceptance criterion passed with evidence.
 * - A passed criterion always lists evidence.
 * - Provider claims are never marked as evidence.
 */
export function validateTicketReport(report: TicketReport): Result<TicketReport, readonly ValidationIssue[]> {
  const issues: ValidationIssue[] = [];
  const add = (path: string, message: string) => issues.push({ path, message });
  if (report.schemaVersion !== REPORT_SCHEMA_VERSION) add('schemaVersion', `must be ${REPORT_SCHEMA_VERSION}`);
  if (!isReportId(report.reportId)) add('reportId', 'must look like "RPT-YYYYMMDD-" followed by 12 hex characters');
  if (!isTicketId(report.ticketId) || report.ticket.id !== report.ticketId) add('ticketId', 'must be the ticket\'s ID');
  if (!(OVERALL_STATUSES as readonly string[]).includes(report.overall.status)) add('overall.status', `must be one of ${OVERALL_STATUSES.join(', ')}`);
  if (report.providerClaimsUsedAsEvidence !== false) add('providerClaimsUsedAsEvidence', 'must be false');
  report.acceptanceCriteria.forEach((c, i) => {
    if (c.status === 'passed' && c.evidence.length === 0) add(`acceptanceCriteria[${i}]`, 'cannot be passed without evidence');
  });
  if (report.overall.status === 'completed') {
    if (report.safety.decision === 'blocked') add('overall.status', 'cannot be "completed" when the safety decision is "blocked"');
    if (report.execution.status !== 'completed') add('overall.status', 'cannot be "completed" unless the execution completed');
    if (report.validation.status !== 'passed') add('overall.status', 'cannot be "completed" unless independent validation passed');
    if (report.acceptanceCriteria.length === 0 || report.acceptanceCriteria.some((c) => c.status !== 'passed')) {
      add('overall.status', 'cannot be "completed" unless every acceptance criterion passed');
    }
  }
  return issues.length > 0 ? { ok: false, error: issues } : { ok: true, value: report };
}
