import {
  COMPLEXITY_LEVELS,
  CONFIDENCE_LEVELS,
  PLAN_CLARIFICATION_CODES,
  PLAN_METHODS,
  PLAN_SCHEMA_VERSION,
  PLAN_STATUSES,
  PLATFORM_AREAS,
  type ImplementationPlan,
  type PlanClarificationCode,
  type PlanDraft,
  type Result,
  type Ticket,
  type TicketStatus,
  type ValidationIssue,
} from '../../types/index.js';
import { isTicketId } from '../tickets/id.js';
import { MAX_TICKET_LENGTH } from '../tickets/input.js';
import { MAX_STORED_TITLE_LENGTH, isIsoTimestamp, isTicketStatus } from '../tickets/validation.js';

/** Most entries allowed in any list in a plan (steps, criteria, ...). */
export const MAX_PLAN_ITEMS = 1000;
/** Longest text allowed in a plan field. Matches the ticket size limit. */
export const MAX_PLAN_TEXT_LENGTH = MAX_TICKET_LENGTH;
export const MAX_SUMMARY_LENGTH = 2000;
const MAX_PROVIDER_NAME_LENGTH = 100;

const REQUIREMENT_ID = /^R[1-9]\d*$/;
const AREA_IDS: readonly string[] = PLATFORM_AREAS.map((a) => a.id);

const DRAFT_KEYS = [
  'summary',
  'platformAreas',
  'complexity',
  'steps',
  'acceptanceCriteria',
  'dependencies',
  'assumptions',
  'risks',
  'unresolvedQuestions',
] as const;
const PLAN_KEYS = [
  ...DRAFT_KEYS,
  'schemaVersion',
  'ticket',
  'clarification',
  'status',
  'createdAt',
  'generatedBy',
] as const;

type Obj = Record<string, unknown>;
type Issues = ValidationIssue[];

function isObject(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function oneOf<T extends string>(table: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (table as readonly string[]).includes(value);
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

/** Rejects properties the schema does not define, so malformed output cannot slip extra data through. */
function checkKeys(value: Obj, allowed: readonly string[], at: string, issues: Issues): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) issues.push({ path: at === '' ? key : `${at}.${key}`, message: 'is not a known field' });
  }
}

function checkText(value: unknown, at: string, issues: Issues, max = MAX_PLAN_TEXT_LENGTH): void {
  if (!isNonEmptyString(value)) issues.push({ path: at, message: 'must be a non-empty string' });
  else if (value.length > max) issues.push({ path: at, message: `must be at most ${max} characters` });
}

/** What requirement IDs may be cited: the ticket's own, or (without a ticket) any well-formed ID. */
interface Context {
  readonly issues: Issues;
  readonly requirementIds: ReadonlySet<string> | undefined;
  /** The ticket's own acceptance criteria (ID -> text), when it states any. */
  readonly declaredCriteria: ReadonlyMap<string, string> | undefined;
}

function checkRequirementRefs(value: unknown, at: string, ctx: Context, minimum: 0 | 1): void {
  if (!Array.isArray(value)) {
    ctx.issues.push({ path: at, message: 'must be an array of requirement ids' });
    return;
  }
  if (value.length < minimum) {
    ctx.issues.push({ path: at, message: 'must cite at least one ticket requirement' });
  }
  const seen = new Set<string>();
  value.forEach((ref: unknown, i) => {
    if (typeof ref !== 'string' || !REQUIREMENT_ID.test(ref)) {
      ctx.issues.push({ path: `${at}[${i}]`, message: 'must look like "R1"' });
    } else if (ctx.requirementIds !== undefined && !ctx.requirementIds.has(ref)) {
      ctx.issues.push({ path: `${at}[${i}]`, message: `"${ref}" is not a requirement of the ticket` });
    } else if (seen.has(ref)) {
      ctx.issues.push({ path: `${at}[${i}]`, message: `duplicate reference "${ref}"` });
    }
    if (typeof ref === 'string') seen.add(ref);
  });
}

/**
 * Validates a list of plan items with ids like "S1": array shape, size limit,
 * known keys, unique well-formed ids, then `each` for item-specific fields.
 * `each` receives the ids of the items before it.
 */
function checkItems(
  value: unknown,
  at: string,
  prefix: string,
  keys: readonly string[],
  ctx: Context,
  each: (item: Obj, at: string, earlierIds: ReadonlySet<string>) => void,
): void {
  if (!Array.isArray(value)) {
    ctx.issues.push({ path: at, message: 'must be an array' });
    return;
  }
  if (value.length > MAX_PLAN_ITEMS) {
    ctx.issues.push({ path: at, message: `must have at most ${MAX_PLAN_ITEMS} entries` });
    return;
  }
  const pattern = new RegExp(`^${prefix}[1-9]\\d*$`);
  const ids = new Set<string>();
  value.forEach((item: unknown, i) => {
    const itemAt = `${at}[${i}]`;
    if (!isObject(item)) {
      ctx.issues.push({ path: itemAt, message: 'must be an object' });
      return;
    }
    checkKeys(item, keys, itemAt, ctx.issues);
    if (typeof item.id !== 'string' || !pattern.test(item.id)) {
      ctx.issues.push({ path: `${itemAt}.id`, message: `must look like "${prefix}1"` });
    } else if (ids.has(item.id)) {
      ctx.issues.push({ path: `${itemAt}.id`, message: `duplicate id "${item.id}"` });
    }
    each(item, itemAt, ids);
    if (typeof item.id === 'string') ids.add(item.id);
  });
}

function checkPlatformAreas(value: unknown, ctx: Context): void {
  const at = 'platformAreas';
  if (!isObject(value)) {
    ctx.issues.push({ path: at, message: 'must be an object (use an empty "areas" list when unknown)' });
    return;
  }
  checkKeys(value, ['areas', 'primary'], at, ctx.issues);
  if (!Array.isArray(value.areas)) {
    ctx.issues.push({ path: `${at}.areas`, message: 'must be an array' });
    return;
  }
  const seen = new Set<string>();
  value.areas.forEach((entry: unknown, i) => {
    const entryAt = `${at}.areas[${i}]`;
    if (!isObject(entry)) {
      ctx.issues.push({ path: entryAt, message: 'must be an object' });
      return;
    }
    checkKeys(entry, ['area', 'confidence', 'rationale', 'requirementIds'], entryAt, ctx.issues);
    if (!oneOf(AREA_IDS, entry.area)) {
      ctx.issues.push({ path: `${entryAt}.area`, message: `must be one of ${AREA_IDS.join(', ')}` });
    } else if (seen.has(entry.area)) {
      ctx.issues.push({ path: `${entryAt}.area`, message: `duplicate area "${entry.area}"` });
    } else {
      seen.add(entry.area);
    }
    if (!oneOf(CONFIDENCE_LEVELS, entry.confidence)) {
      ctx.issues.push({ path: `${entryAt}.confidence`, message: `must be one of ${CONFIDENCE_LEVELS.join(', ')}` });
    }
    checkText(entry.rationale, `${entryAt}.rationale`, ctx.issues);
    checkRequirementRefs(entry.requirementIds, `${entryAt}.requirementIds`, ctx, 0);
  });
  if (value.primary !== undefined && !(typeof value.primary === 'string' && seen.has(value.primary))) {
    ctx.issues.push({ path: `${at}.primary`, message: 'must be one of the listed areas when present' });
  }
}

function checkComplexity(value: unknown, issues: Issues): void {
  if (!isObject(value)) {
    issues.push({ path: 'complexity', message: 'must be an object' });
    return;
  }
  checkKeys(value, ['level', 'rationale'], 'complexity', issues);
  if (!oneOf(COMPLEXITY_LEVELS, value.level)) {
    issues.push({ path: 'complexity.level', message: `must be one of ${COMPLEXITY_LEVELS.join(', ')}` });
  }
  // An estimate without an explanation is not accepted.
  checkText(value.rationale, 'complexity.rationale', issues);
}

function checkDraftFields(value: Obj, ctx: Context): void {
  checkText(value.summary, 'summary', ctx.issues, MAX_SUMMARY_LENGTH);
  checkPlatformAreas(value.platformAreas, ctx);
  checkComplexity(value.complexity, ctx.issues);

  checkItems(value.steps, 'steps', 'S', ['id', 'description', 'requirementIds', 'dependsOn'], ctx, (step, at, earlier) => {
    checkText(step.description, `${at}.description`, ctx.issues);
    checkRequirementRefs(step.requirementIds, `${at}.requirementIds`, ctx, 1);
    if (!Array.isArray(step.dependsOn)) {
      ctx.issues.push({ path: `${at}.dependsOn`, message: 'must be an array of step ids' });
      return;
    }
    // Only earlier steps may be depended on, which rules out cycles and self-references.
    step.dependsOn.forEach((dep: unknown, i) => {
      if (typeof dep !== 'string' || !earlier.has(dep)) {
        ctx.issues.push({ path: `${at}.dependsOn[${i}]`, message: 'must be the id of an earlier step' });
      }
    });
  });
  // A ticket that states its own acceptance criteria gets exactly those: same
  // IDs, the ticket's text, none added or left out. They are not derived from
  // requirements, so they may cite none. Otherwise each criterion is derived
  // from (and cites) at least one requirement.
  const declared = ctx.declaredCriteria;
  checkItems(value.acceptanceCriteria, 'acceptanceCriteria', 'AC', ['id', 'description', 'requirementIds'], ctx, (c, at) => {
    checkText(c.description, `${at}.description`, ctx.issues);
    checkRequirementRefs(c.requirementIds, `${at}.requirementIds`, ctx, declared ? 0 : 1);
    if (declared === undefined || typeof c.id !== 'string') return;
    const text = declared.get(c.id);
    if (text === undefined) {
      ctx.issues.push({ path: `${at}.id`, message: `"${c.id}" is not an acceptance criterion of the ticket; use the ticket's criteria only` });
    } else if (c.description !== text) {
      ctx.issues.push({ path: `${at}.description`, message: `must be the ticket's own text for ${c.id}` });
    }
  });
  if (declared !== undefined && Array.isArray(value.acceptanceCriteria)) {
    const present = new Set(value.acceptanceCriteria.map((c: unknown) => (isObject(c) ? c.id : undefined)));
    for (const id of declared.keys()) {
      if (!present.has(id)) ctx.issues.push({ path: 'acceptanceCriteria', message: `must include the ticket's acceptance criterion ${id}` });
    }
  }
  checkItems(value.dependencies, 'dependencies', 'D', ['id', 'description', 'requirementIds'], ctx, (d, at) => {
    checkText(d.description, `${at}.description`, ctx.issues);
    checkRequirementRefs(d.requirementIds, `${at}.requirementIds`, ctx, 1);
  });
  checkItems(value.assumptions, 'assumptions', 'A', ['id', 'description'], ctx, (a, at) => {
    checkText(a.description, `${at}.description`, ctx.issues);
  });
  checkItems(value.risks, 'risks', 'K', ['id', 'description', 'requirementIds'], ctx, (r, at) => {
    checkText(r.description, `${at}.description`, ctx.issues);
    checkRequirementRefs(r.requirementIds, `${at}.requirementIds`, ctx, 0);
  });
  checkItems(value.unresolvedQuestions, 'unresolvedQuestions', 'Q', ['id', 'question', 'lines'], ctx, (q, at) => {
    checkText(q.question, `${at}.question`, ctx.issues);
    if (q.lines !== undefined && !(Array.isArray(q.lines) && q.lines.length > 0 && q.lines.every(isPositiveInteger))) {
      ctx.issues.push({ path: `${at}.lines`, message: 'must be a non-empty array of positive integers when present' });
    }
  });
}

function contextFor(ticket: Ticket | undefined, issues: Issues): Context {
  return {
    issues,
    requirementIds: ticket ? new Set(ticket.requirements.map((r) => r.id)) : undefined,
    declaredCriteria: ticket?.acceptanceCriteria ? new Map(ticket.acceptanceCriteria.map((c) => [c.id, c.text])) : undefined,
  };
}

/**
 * Validates a provider's draft against the ticket it was made for.
 * Every cited requirement must exist on that ticket.
 */
export function validatePlanDraft(value: unknown, ticket: Ticket): Result<PlanDraft, readonly ValidationIssue[]> {
  if (!isObject(value)) return { ok: false, error: [{ path: '', message: 'plan must be an object' }] };
  const issues: Issues = [];
  checkKeys(value, DRAFT_KEYS, '', issues);
  checkDraftFields(value, contextFor(ticket, issues));
  return issues.length > 0 ? { ok: false, error: issues } : { ok: true, value: value as unknown as PlanDraft };
}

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
