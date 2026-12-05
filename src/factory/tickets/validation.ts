import {
  ACCEPTANCE_CRITERION_ID_SOURCES,
  TICKET_SCHEMA_VERSION,
  TICKET_STATUSES,
  type Result,
  type Ticket,
  type TicketStatus,
  type ValidationIssue,
} from '../../types/index.js';
import { isTicketId } from './id.js';
import { MAX_TICKET_LENGTH } from './input.js';

/** Hard limit for stored titles; the parser already keeps them shorter. */
export const MAX_STORED_TITLE_LENGTH = 200;

const REQUIREMENT_ID = /^R[1-9]\d*$/;
const ACCEPTANCE_CRITERION_ID = /^AC[1-9]\d*$/;
const TITLE_SOURCES = ['explicit', 'first_line', 'derived'] as const;
const REQUIREMENT_SOURCES = ['list', 'sentence'] as const;
const CLARIFICATION_CODES = [
  'missing_title',
  'no_requirements',
  'too_short',
  'unresolved_markers',
  'open_questions',
  'empty_acceptance_criteria',
  'acceptance_criterion_ids',
] as const;

type Obj = Record<string, unknown>;

function isObject(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function oneOf<T extends string>(table: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (table as readonly string[]).includes(value);
}

export function isTicketStatus(value: unknown): value is TicketStatus {
  return oneOf(TICKET_STATUSES, value);
}

/** True for a canonical ISO 8601 UTC timestamp as produced by `Date#toISOString`. */
export function isIsoTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date.toISOString() === value;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function validateRequirements(value: unknown, issues: ValidationIssue[]): void {
  if (!Array.isArray(value)) {
    issues.push({ path: 'requirements', message: 'must be an array' });
    return;
  }
  const ids = new Set<string>();
  value.forEach((req: unknown, i) => {
    const at = `requirements[${i}]`;
    if (!isObject(req)) {
      issues.push({ path: at, message: 'must be an object' });
      return;
    }
    if (typeof req.id !== 'string' || !REQUIREMENT_ID.test(req.id)) {
      issues.push({ path: `${at}.id`, message: 'must look like "R1", "R2", ...' });
    } else if (ids.has(req.id)) {
      issues.push({ path: `${at}.id`, message: `duplicate requirement id "${req.id}"` });
    } else {
      ids.add(req.id);
    }
    if (!isNonEmptyString(req.text)) {
      issues.push({ path: `${at}.text`, message: 'must be a non-empty string' });
    }
    if (!isPositiveInteger(req.line)) {
      issues.push({ path: `${at}.line`, message: 'must be a positive integer' });
    }
    if (!oneOf(REQUIREMENT_SOURCES, req.source)) {
      issues.push({ path: `${at}.source`, message: `must be one of ${REQUIREMENT_SOURCES.join(', ')}` });
    }
    // A parent must appear earlier in the list, which also rules out cycles.
    if (req.parentId !== undefined && (typeof req.parentId !== 'string' || !ids.has(req.parentId) || req.parentId === req.id)) {
      issues.push({ path: `${at}.parentId`, message: 'must reference an earlier requirement id' });
    }
    if (req.section !== undefined && !isNonEmptyString(req.section)) {
      issues.push({ path: `${at}.section`, message: 'must be a non-empty string when present' });
    }
  });
}

/** Acceptance criteria stated in the ticket: optional (absent on older tickets), unique "AC<n>" IDs. */
function validateAcceptanceCriteria(value: unknown, issues: ValidationIssue[]): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) {
    issues.push({ path: 'acceptanceCriteria', message: 'must be an array when present' });
    return;
  }
  const ids = new Set<string>();
  value.forEach((criterion: unknown, i) => {
    const at = `acceptanceCriteria[${i}]`;
    if (!isObject(criterion)) {
      issues.push({ path: at, message: 'must be an object' });
      return;
    }
    if (typeof criterion.id !== 'string' || !ACCEPTANCE_CRITERION_ID.test(criterion.id)) {
      issues.push({ path: `${at}.id`, message: 'must look like "AC1", "AC2", ...' });
    } else if (ids.has(criterion.id)) {
      issues.push({ path: `${at}.id`, message: `duplicate acceptance criterion id "${criterion.id}"` });
    } else {
      ids.add(criterion.id);
    }
    if (!oneOf(ACCEPTANCE_CRITERION_ID_SOURCES, criterion.idSource)) {
      issues.push({ path: `${at}.idSource`, message: `must be one of ${ACCEPTANCE_CRITERION_ID_SOURCES.join(', ')}` });
    }
    if (!isNonEmptyString(criterion.text)) {
      issues.push({ path: `${at}.text`, message: 'must be a non-empty string' });
    }
    if (!isPositiveInteger(criterion.line)) {
      issues.push({ path: `${at}.line`, message: 'must be a positive integer' });
    }
    if (!oneOf(REQUIREMENT_SOURCES, criterion.source)) {
      issues.push({ path: `${at}.source`, message: `must be one of ${REQUIREMENT_SOURCES.join(', ')}` });
    }
  });
}

function validateClarification(value: unknown, issues: ValidationIssue[]): void {
  if (!isObject(value)) {
    issues.push({ path: 'clarification', message: 'must be an object' });
    return;
  }
  if (typeof value.required !== 'boolean') {
    issues.push({ path: 'clarification.required', message: 'must be a boolean' });
  }
  if (!Array.isArray(value.reasons)) {
    issues.push({ path: 'clarification.reasons', message: 'must be an array' });
    return;
  }
  value.reasons.forEach((reason: unknown, i) => {
    const at = `clarification.reasons[${i}]`;
    if (!isObject(reason)) {
      issues.push({ path: at, message: 'must be an object' });
      return;
    }
    if (!oneOf(CLARIFICATION_CODES, reason.code)) {
      issues.push({ path: `${at}.code`, message: `must be one of ${CLARIFICATION_CODES.join(', ')}` });
    }
    if (!isNonEmptyString(reason.message)) {
      issues.push({ path: `${at}.message`, message: 'must be a non-empty string' });
    }
    if (reason.lines !== undefined && !(Array.isArray(reason.lines) && reason.lines.every(isPositiveInteger))) {
      issues.push({ path: `${at}.lines`, message: 'must be an array of positive integers' });
    }
  });
  if (typeof value.required === 'boolean' && value.required !== value.reasons.length > 0) {
    issues.push({
      path: 'clarification.required',
      message: 'must be true exactly when there are clarification reasons',
    });
  }
}

function validateClassification(value: unknown, issues: ValidationIssue[]): void {
  if (value === undefined) return;
  if (!isObject(value)) {
    issues.push({ path: 'classification', message: 'must be an object when present' });
    return;
  }
  for (const key of ['category', 'source'] as const) {
    if (value[key] !== undefined && !isNonEmptyString(value[key])) {
      issues.push({ path: `classification.${key}`, message: 'must be a non-empty string when present' });
    }
  }
  if (value.labels !== undefined && !(Array.isArray(value.labels) && value.labels.every(isNonEmptyString))) {
    issues.push({ path: 'classification.labels', message: 'must be an array of non-empty strings' });
  }
}

/**
 * Validates an unknown value (for example, JSON read from disk) as a Ticket.
 * Collects every problem rather than stopping at the first.
 */
export function validateTicket(
  value: unknown,
  options: { readonly maxLength?: number } = {},
): Result<Ticket, readonly ValidationIssue[]> {
  const maxLength = options.maxLength ?? MAX_TICKET_LENGTH;
  if (!isObject(value)) {
    return { ok: false, error: [{ path: '', message: 'ticket must be an object' }] };
  }
  const issues: ValidationIssue[] = [];

  if (value.schemaVersion !== TICKET_SCHEMA_VERSION) {
    issues.push({ path: 'schemaVersion', message: `must be ${TICKET_SCHEMA_VERSION}` });
  }
  if (!isTicketId(value.id)) {
    issues.push({ path: 'id', message: 'must look like "T-YYYYMMDD-" followed by 12 hex characters' });
  }
  if (!isNonEmptyString(value.title)) {
    issues.push({ path: 'title', message: 'is required' });
  } else if (value.title.length > MAX_STORED_TITLE_LENGTH) {
    issues.push({ path: 'title', message: `must be at most ${MAX_STORED_TITLE_LENGTH} characters` });
  }
  if (!oneOf(TITLE_SOURCES, value.titleSource)) {
    issues.push({ path: 'titleSource', message: `must be one of ${TITLE_SOURCES.join(', ')}` });
  }
  if (!isNonEmptyString(value.description)) {
    issues.push({ path: 'description', message: 'is required' });
  } else if (value.description.length > maxLength) {
    issues.push({ path: 'description', message: `must be at most ${maxLength} characters` });
  }
  if (!isTicketStatus(value.status)) {
    issues.push({ path: 'status', message: `must be one of ${TICKET_STATUSES.join(', ')}` });
  }
  if (!isIsoTimestamp(value.createdAt)) {
    issues.push({ path: 'createdAt', message: 'must be an ISO 8601 UTC timestamp like 2026-01-31T12:00:00.000Z' });
  }
  validateRequirements(value.requirements, issues);
  validateAcceptanceCriteria(value.acceptanceCriteria, issues);
  validateClarification(value.clarification, issues);
  validateClassification(value.classification, issues);

  return issues.length > 0 ? { ok: false, error: issues } : { ok: true, value: value as unknown as Ticket };
}

/** Reports every ticket ID that occurs more than once. */
export function findDuplicateTicketIds(tickets: readonly Pick<Ticket, 'id'>[]): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const { id } of tickets) {
    if (seen.has(id)) duplicates.add(id);
    seen.add(id);
  }
  return [...duplicates];
}

export function formatValidationIssues(issues: readonly ValidationIssue[]): string {
  return issues.map((i) => `${i.path === '' ? '(root)' : i.path}: ${i.message}`).join('\n');
}
