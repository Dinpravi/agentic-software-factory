import { createTicketIdGenerator, type TicketIdGeneratorDeps } from '../tickets/id.js';

/** Report IDs look like ticket IDs with an "RPT" prefix: `RPT-20261205-3f9a1c0b7e42`. */
export const REPORT_ID_PATTERN = /^RPT-\d{8}-[0-9a-f]{12}$/;

export function isReportId(value: unknown): value is string {
  return typeof value === 'string' && REPORT_ID_PATTERN.test(value);
}

/** Same scheme and uniqueness guarantees as ticket IDs (UTC date plus 48 random bits). */
export function createReportIdGenerator(deps: TicketIdGeneratorDeps): () => string {
  const next = createTicketIdGenerator(deps);
  return () => `RPT-${next().slice(2)}`;
}
