import { createTicketIdGenerator, type TicketIdGeneratorDeps } from '../tickets/id.js';

/** Execution IDs look like ticket IDs with an "E" prefix: `E-20261205-3f9a1c0b7e42`. */
export const EXECUTION_ID_PATTERN = /^E-\d{8}-[0-9a-f]{12}$/;

export function isExecutionId(value: unknown): value is string {
  return typeof value === 'string' && EXECUTION_ID_PATTERN.test(value);
}

/** Same scheme and uniqueness guarantees as ticket IDs (UTC date plus 48 random bits). */
export function createExecutionIdGenerator(deps: TicketIdGeneratorDeps): () => string {
  const next = createTicketIdGenerator(deps);
  return () => `E-${next().slice(2)}`;
}
