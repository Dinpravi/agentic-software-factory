import { createTicketIdGenerator, type TicketIdGeneratorDeps } from '../tickets/id.js';

/** Validation IDs look like ticket IDs with a "V" prefix: `V-20261205-3f9a1c0b7e42`. */
export const VALIDATION_ID_PATTERN = /^V-\d{8}-[0-9a-f]{12}$/;

export function isValidationId(value: unknown): value is string {
  return typeof value === 'string' && VALIDATION_ID_PATTERN.test(value);
}

/** Same scheme and uniqueness guarantees as ticket IDs (UTC date plus 48 random bits). */
export function createValidationIdGenerator(deps: TicketIdGeneratorDeps): () => string {
  const next = createTicketIdGenerator(deps);
  return () => `V-${next().slice(2)}`;
}
