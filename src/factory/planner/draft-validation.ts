import { COMPLEXITY_LEVELS, CONFIDENCE_LEVELS, type PlanDraft, type Result, type Ticket, type ValidationIssue } from '../../types/index.js';
import {
  AREA_IDS,
  MAX_SUMMARY_LENGTH,
  checkItems,
  checkKeys,
  checkRequirementRefs,
  checkText,
  contextFor,
  isObject,
  isPositiveInteger,
  oneOf,
  type Context,
  type Issues,
  type Obj,
} from './plan-schema.js';

export const DRAFT_KEYS = [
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

/** Checks the fields a provider drafts; shared by draft and full-plan validation. */
export function checkDraftFields(value: Obj, ctx: Context): void {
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
