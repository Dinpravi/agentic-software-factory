import type { ClockPort } from '../../adapters/clock.js';
import { TICKET_SCHEMA_VERSION, type Result, type Ticket, type ValidationIssue } from '../../types/index.js';
import type { TicketIdGenerator } from './id.js';
import { acceptTicketInput, type TicketInputError } from './input.js';
import { parseTicketText } from './parser.js';
import type { RepositoryError, TicketRepository } from './repository.js';
import { validateTicket } from './validation.js';

export interface TicketFactoryDeps {
  readonly clock: ClockPort;
  readonly generateId: TicketIdGenerator;
}

export type CreateTicketError =
  | { readonly stage: 'input'; readonly error: TicketInputError }
  | { readonly stage: 'validation'; readonly issues: readonly ValidationIssue[] };

/**
 * Builds a validated Ticket from raw text, without storing it.
 * Pipeline: input checks -> parse -> assign ID and timestamp -> validate.
 */
export function createTicket(
  raw: unknown,
  deps: TicketFactoryDeps,
  options: { readonly maxLength?: number } = {},
): Result<Ticket, CreateTicketError> {
  const input = acceptTicketInput(raw, options);
  if (!input.ok) return { ok: false, error: { stage: 'input', error: input.error } };

  const parsed = parseTicketText(input.value);
  const candidate: Ticket = {
    schemaVersion: TICKET_SCHEMA_VERSION,
    id: deps.generateId(),
    title: parsed.title,
    titleSource: parsed.titleSource,
    description: input.value,
    requirements: parsed.requirements,
    ...(parsed.acceptanceCriteria !== undefined ? { acceptanceCriteria: parsed.acceptanceCriteria } : {}),
    status: parsed.clarification.required ? 'needs_clarification' : 'new',
    createdAt: deps.clock.now().toISOString(),
    clarification: parsed.clarification,
  };

  const validation = validateTicket(candidate, options);
  if (!validation.ok) return { ok: false, error: { stage: 'validation', issues: validation.error } };
  return { ok: true, value: validation.value };
}

export interface IngestDeps extends TicketFactoryDeps {
  readonly repository: TicketRepository;
}

export type IngestError =
  | CreateTicketError
  | { readonly stage: 'storage'; readonly error: RepositoryError };

/** How many fresh IDs to try if the repository reports an ID collision. */
const MAX_ID_RETRIES = 3;

/**
 * Creates a ticket from raw text and saves it. If the generated ID already
 * exists in storage, a new ID is generated rather than overwriting.
 */
export function ingestTicket(
  raw: unknown,
  deps: IngestDeps,
  options: { readonly maxLength?: number } = {},
): Result<Ticket, IngestError> {
  const created = createTicket(raw, deps, options);
  if (!created.ok) return created;

  let ticket = created.value;
  for (let attempt = 0; ; attempt++) {
    const saved = deps.repository.save(ticket);
    if (saved.ok) return saved;
    if (saved.error.code !== 'duplicate' || attempt >= MAX_ID_RETRIES) {
      return { ok: false, error: { stage: 'storage', error: saved.error } };
    }
    ticket = { ...ticket, id: deps.generateId() };
  }
}

export function describeIngestError(error: IngestError): string {
  switch (error.stage) {
    case 'input':
      return `Ticket rejected: ${error.error.message}`;
    case 'validation':
      return `Ticket failed validation:\n${error.issues.map((i) => `  ${i.path}: ${i.message}`).join('\n')}`;
    case 'storage':
      return `Ticket could not be stored: ${error.error.message}`;
  }
}
