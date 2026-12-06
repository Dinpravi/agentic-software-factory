import {
  PLAN_CLARIFICATION_CODES,
  PLAN_METHODS,
  PLAN_SCHEMA_VERSION,
  PLAN_STATUSES,
  type ImplementationPlan,
  type PlanClarificationCode,
  type PlanDraft,
  type Result,
  type Ticket,
  type TicketStatus,
  type ValidationIssue,
} from '../../types/index.js';
import { isTicketId } from '../tickets/id.js';
import { MAX_STORED_TITLE_LENGTH, isIsoTimestamp, isTicketStatus } from '../tickets/validation.js';
import { checkDraftFields, DRAFT_KEYS } from './draft-validation.js';
import { checkKeys, checkText, contextFor, isObject, oneOf, type Issues } from './plan-schema.js';

export { validatePlanDraft } from './draft-validation.js';
export { MAX_PLAN_ITEMS, MAX_PLAN_TEXT_LENGTH, MAX_SUMMARY_LENGTH } from './plan-schema.js';

const MAX_PROVIDER_NAME_LENGTH = 100;

const PLAN_KEYS = [
  ...DRAFT_KEYS,
  'schemaVersion',
  'ticket',
  'clarification',
  'status',
  'createdAt',
  'generatedBy',
] as const;

/** What the planner knows about the ticket when deciding readiness. */
export interface ReadinessFacts {
  readonly ticketStatus: TicketStatus;
  readonly ticketNeedsClarification: boolean;
  /** Unknown when validating a stored plan without its ticket. */
  readonly requirementCount: number | undefined;
}

/**
 * The clarification reasons a plan must carry. A plan is "ready" only when
 * this is empty, so a provider cannot mark an under-specified ticket ready.
 */
export function requiredClarificationCodes(facts: ReadinessFacts, draft: PlanDraft): PlanClarificationCode[] {
  const codes: PlanClarificationCode[] = [];
  if (facts.ticketNeedsClarification || facts.ticketStatus === 'needs_clarification') {
    codes.push('ticket_needs_clarification');
  }
  if (facts.requirementCount === 0) codes.push('no_requirements');
  if (draft.steps.length === 0) codes.push('no_implementation_steps');
  if (draft.acceptanceCriteria.length === 0) codes.push('no_acceptance_criteria');
  if (draft.unresolvedQuestions.length > 0) codes.push('unresolved_questions');
  return codes;
}

function checkTicketReference(value: unknown, ticket: Ticket | undefined, issues: Issues): void {
  if (!isObject(value)) {
    issues.push({ path: 'ticket', message: 'must be an object' });
    return;
  }
  checkKeys(value, ['id', 'title', 'status', 'createdAt'], 'ticket', issues);
  if (!isTicketId(value.id)) issues.push({ path: 'ticket.id', message: 'must be a ticket ID' });
  checkText(value.title, 'ticket.title', issues, MAX_STORED_TITLE_LENGTH);
  if (!isTicketStatus(value.status)) issues.push({ path: 'ticket.status', message: 'must be a ticket status' });
  if (!isIsoTimestamp(value.createdAt)) {
    issues.push({ path: 'ticket.createdAt', message: 'must be an ISO 8601 UTC timestamp' });
  }
  if (ticket) {
    for (const key of ['id', 'title', 'status', 'createdAt'] as const) {
      if (value[key] !== ticket[key]) {
        issues.push({ path: `ticket.${key}`, message: `does not match the ticket (${JSON.stringify(ticket[key])})` });
      }
    }
  }
}

function checkClarification(value: unknown, issues: Issues): PlanClarificationCode[] | undefined {
  if (!isObject(value)) {
    issues.push({ path: 'clarification', message: 'must be an object' });
    return undefined;
  }
  checkKeys(value, ['required', 'reasons'], 'clarification', issues);
  if (typeof value.required !== 'boolean') issues.push({ path: 'clarification.required', message: 'must be a boolean' });
  if (!Array.isArray(value.reasons)) {
    issues.push({ path: 'clarification.reasons', message: 'must be an array' });
    return undefined;
  }
  const codes: PlanClarificationCode[] = [];
  value.reasons.forEach((reason: unknown, i) => {
    const at = `clarification.reasons[${i}]`;
    if (!isObject(reason)) {
      issues.push({ path: at, message: 'must be an object' });
      return;
    }
    checkKeys(reason, ['code', 'message'], at, issues);
    if (!oneOf(PLAN_CLARIFICATION_CODES, reason.code)) {
      issues.push({ path: `${at}.code`, message: `must be one of ${PLAN_CLARIFICATION_CODES.join(', ')}` });
    } else if (codes.includes(reason.code)) {
      issues.push({ path: `${at}.code`, message: `duplicate reason "${reason.code}"` });
    } else {
      codes.push(reason.code);
    }
    checkText(reason.message, `${at}.message`, issues);
  });
  if (typeof value.required === 'boolean' && value.required !== value.reasons.length > 0) {
    issues.push({ path: 'clarification.required', message: 'must be true exactly when there are reasons' });
  }
  return codes;
}

/**
 * Validates a complete implementation plan, for example one built by the
 * planner service or read back from storage. With `ticket`, references are
 * checked against that ticket; without it, only their format is checked.
 *
 * Besides the schema, this enforces readiness: a plan whose ticket needs
 * clarification, or that has no steps, no acceptance criteria or open
 * questions, cannot be "ready".
 */
export function validateImplementationPlan(
  value: unknown,
  options: { readonly ticket?: Ticket } = {},
): Result<ImplementationPlan, readonly ValidationIssue[]> {
  if (!isObject(value)) return { ok: false, error: [{ path: '', message: 'plan must be an object' }] };
  const issues: Issues = [];
  const { ticket } = options;
  checkKeys(value, PLAN_KEYS, '', issues);

  if (value.schemaVersion !== PLAN_SCHEMA_VERSION) {
    issues.push({ path: 'schemaVersion', message: `must be ${PLAN_SCHEMA_VERSION}` });
  }
  checkTicketReference(value.ticket, ticket, issues);
  const draftIssueCount = issues.length;
  checkDraftFields(value, contextFor(ticket, issues));
  const draftValid = issues.length === draftIssueCount;

  if (!isIsoTimestamp(value.createdAt)) {
    issues.push({ path: 'createdAt', message: 'must be an ISO 8601 UTC timestamp like 2026-01-31T12:00:00.000Z' });
  } else if (isObject(value.ticket) && isIsoTimestamp(value.ticket.createdAt) && value.createdAt < value.ticket.createdAt) {
    issues.push({ path: 'createdAt', message: 'must not be earlier than the ticket was created' });
  }

  if (!isObject(value.generatedBy)) {
    issues.push({ path: 'generatedBy', message: 'must be an object' });
  } else {
    checkKeys(value.generatedBy, ['provider', 'method'], 'generatedBy', issues);
    checkText(value.generatedBy.provider, 'generatedBy.provider', issues, MAX_PROVIDER_NAME_LENGTH);
    if (!oneOf(PLAN_METHODS, value.generatedBy.method)) {
      issues.push({ path: 'generatedBy.method', message: `must be one of ${PLAN_METHODS.join(', ')}` });
    }
  }

  const codes = checkClarification(value.clarification, issues);
  if (!oneOf(PLAN_STATUSES, value.status)) {
    issues.push({ path: 'status', message: `must be one of ${PLAN_STATUSES.join(', ')}` });
  } else if (isObject(value.clarification) && typeof value.clarification.required === 'boolean') {
    const expected = value.clarification.required ? 'needs_clarification' : 'ready';
    if (value.status !== expected) issues.push({ path: 'status', message: `must be "${expected}" given clarification` });
  }

  // Readiness rules need well-formed draft fields and a usable ticket reference.
  if (codes !== undefined && draftValid && isObject(value.ticket) && isTicketStatus(value.ticket.status)) {
    const facts: ReadinessFacts = {
      ticketStatus: value.ticket.status,
      ticketNeedsClarification: ticket?.clarification.required ?? false,
      requirementCount: ticket?.requirements.length,
    };
    for (const code of requiredClarificationCodes(facts, value as unknown as PlanDraft)) {
      if (!codes.includes(code)) {
        issues.push({ path: 'clarification.reasons', message: `must include "${code}"` });
      }
    }
  }

  return issues.length > 0 ? { ok: false, error: issues } : { ok: true, value: value as unknown as ImplementationPlan };
}
