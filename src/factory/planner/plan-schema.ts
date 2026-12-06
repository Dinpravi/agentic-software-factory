import { PLATFORM_AREAS, type Ticket, type ValidationIssue } from '../../types/index.js';
import { MAX_TICKET_LENGTH } from '../tickets/input.js';

/**
 * Shared building blocks for plan validation: limits, type guards and the
 * generic checks for keys, text, requirement references and ID'd item lists.
 */

/** Most entries allowed in any list in a plan (steps, criteria, ...). */
export const MAX_PLAN_ITEMS = 1000;
/** Longest text allowed in a plan field. Matches the ticket size limit. */
export const MAX_PLAN_TEXT_LENGTH = MAX_TICKET_LENGTH;
export const MAX_SUMMARY_LENGTH = 2000;

const REQUIREMENT_ID = /^R[1-9]\d*$/;
export const AREA_IDS: readonly string[] = PLATFORM_AREAS.map((a) => a.id);

export type Obj = Record<string, unknown>;
export type Issues = ValidationIssue[];

export function isObject(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

export function oneOf<T extends string>(table: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (table as readonly string[]).includes(value);
}

export function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

/** Rejects properties the schema does not define, so malformed output cannot slip extra data through. */
export function checkKeys(value: Obj, allowed: readonly string[], at: string, issues: Issues): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) issues.push({ path: at === '' ? key : `${at}.${key}`, message: 'is not a known field' });
  }
}

export function checkText(value: unknown, at: string, issues: Issues, max = MAX_PLAN_TEXT_LENGTH): void {
  if (!isNonEmptyString(value)) issues.push({ path: at, message: 'must be a non-empty string' });
  else if (value.length > max) issues.push({ path: at, message: `must be at most ${max} characters` });
}

/** What requirement IDs may be cited: the ticket's own, or (without a ticket) any well-formed ID. */
export interface Context {
  readonly issues: Issues;
  readonly requirementIds: ReadonlySet<string> | undefined;
  /** The ticket's own acceptance criteria (ID -> text), when it states any. */
  readonly declaredCriteria: ReadonlyMap<string, string> | undefined;
}

export function contextFor(ticket: Ticket | undefined, issues: Issues): Context {
  return {
    issues,
    requirementIds: ticket ? new Set(ticket.requirements.map((r) => r.id)) : undefined,
    declaredCriteria: ticket?.acceptanceCriteria ? new Map(ticket.acceptanceCriteria.map((c) => [c.id, c.text])) : undefined,
  };
}

export function checkRequirementRefs(value: unknown, at: string, ctx: Context, minimum: 0 | 1): void {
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
export function checkItems(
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
