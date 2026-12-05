import type { ClarificationReason, RequirementSource, TicketAcceptanceCriterion } from '../../types/index.js';

/**
 * Acceptance criteria stated in a ticket: which headings open such a section,
 * how "AC1: ..." labels are read inside it, and how IDs are kept or assigned.
 *
 * Pure helpers for the parser. They never reword a criterion: the text is
 * what the author wrote, minus the list marker and the ID label.
 */

/** Highest criterion number read from a label ("AC999"). */
const MAX_CRITERION_NUMBER = 999;

/** Strips markdown emphasis around a whole line ("**Foo:**", "__Foo__:") and surrounding space. */
export function stripEmphasis(text: string): string {
  const trimmed = text.trim();
  for (const mark of ['**', '__']) {
    if (trimmed.startsWith(mark)) {
      const inner = trimmed.slice(mark.length);
      if (inner.endsWith(`${mark}:`)) return `${inner.slice(0, -mark.length - 1).trim()}:`;
      if (inner.endsWith(mark) && inner.length > mark.length) return inner.slice(0, -mark.length).trim();
    }
  }
  return trimmed;
}

/** A heading's name without emphasis, trailing colon or a trailing "(AC)"-style note. */
export function headingName(text: string): string {
  return stripEmphasis(text)
    .replace(/:$/, '')
    .replace(/[ \t]*\([^()]*\)$/, '')
    .trim();
}

const ACCEPTANCE_SECTION =
  /^(?:acceptance[ \t-]+(?:criteria|criterion|criterias|tests?)|definition[ \t]+of[ \t]+done|done[ \t]+when|success[ \t]+criteria)(?:[ \t]|$)|^acs?$/i;

/** True for headings such as "Acceptance criteria", "Acceptance Criteria (ACs)", "ACs", "Definition of done". */
export function isAcceptanceHeading(text: string): boolean {
  return ACCEPTANCE_SECTION.test(headingName(text));
}

const REQUIREMENTS_SECTION = /^(?:(?:functional|non-functional|technical|business)[ \t]+)?requirements?$/i;

/** True for headings such as "Requirements" or "Functional requirements". */
export function isRequirementsHeading(text: string): boolean {
  return REQUIREMENTS_SECTION.test(headingName(text));
}

export interface CriterionLabel {
  /** The number in the label: "AC-03" -> 3. */
  readonly number: number;
  /** The text after the label, trimmed (may be empty when the text continues on the next line). */
  readonly rest: string;
}

/**
 * Reads an ID label at the start of a criterion: "AC1: text", "AC1 - text",
 * "AC-1. text", "AC 1) text", "[AC1] text", "**AC1:** text", "**AC1**: text".
 * A separator (":", ".", ")", "-", "–", "—"), brackets or emphasis is required,
 * so "AC 230V supply" is not a label. Returns null when there is no usable label.
 */
export function splitCriterionLabel(text: string): CriterionLabel | null {
  let s = text.trimStart();
  const emphasis = s.startsWith('**') ? '**' : s.startsWith('__') ? '__' : '';
  s = s.slice(emphasis.length);
  const bracket = s.startsWith('[');
  if (bracket) s = s.slice(1);
  const id = /^AC[-_ ]?(\d{1,4})/i.exec(s);
  if (id === null) return null;
  const number = Number(id[1]);
  s = s.slice(id[0].length);
  if (/^\d/.test(s)) return null;
  let closed = false;
  if (bracket) {
    if (!s.startsWith(']')) return null;
    s = s.slice(1);
    closed = true;
  }
  if (emphasis !== '' && s.startsWith(emphasis)) {
    s = s.slice(emphasis.length);
    closed = true;
  }
  const separator = /^[ \t]*(?:[:.)–—]|-(?=[ \t]|$))/.exec(s);
  if (separator !== null) s = s.slice(separator[0].length);
  else if (!closed || (s !== '' && !/^[ \t]/.test(s))) return null;
  // "**AC1:** text": the emphasis closes after the separator.
  if (emphasis !== '' && !closed && s.startsWith(emphasis)) s = s.slice(emphasis.length);
  if (number < 1 || number > MAX_CRITERION_NUMBER) return null;
  return { number, rest: s.trim() };
}

/**
 * True when a criterion starts like an ID label but is not a usable one:
 * "AC: text", "ACx: text", "AC0: text", "AC#1: text", "AC1 text".
 */
export function looksLikeCriterionLabel(text: string): boolean {
  return /^(?:\*\*|__)?\[?AC(?:[-_ #]?\d|[-_ #]?[a-z]?[ \t]*[:)\]])/i.test(text.trimStart());
}

/** A criterion as the parser collects it, before IDs are settled. */
export interface CriterionDraft {
  text: string;
  readonly line: number;
  readonly source: RequirementSource;
  /** The number of a usable label, if any. */
  readonly number: number | null;
  /** The text starts like a label that cannot be used. */
  readonly malformed: boolean;
}

/** A draft from one list item, prose line or sentence of criterion text. */
export function criterionDraft(text: string, line: number, source: RequirementSource): CriterionDraft {
  const label = splitCriterionLabel(text);
  if (label !== null) return { text: label.rest, line, source, number: label.number, malformed: false };
  return { text: text.trim(), line, source, number: null, malformed: looksLikeCriterionLabel(text) };
}

/** Appends a nested item or wrapped line to a criterion. */
export function appendToCriterion(draft: CriterionDraft, text: string, nested: boolean): void {
  if (draft.text === '') draft.text = text;
  else if (nested && !draft.text.endsWith(':')) draft.text += `; ${text}`;
  else draft.text += ` ${text}`;
}

/**
 * Settles criterion IDs, in order of appearance:
 * - the first criterion with a usable label keeps it ("ticket");
 * - criteria without one, with a malformed one, or repeating an earlier one,
 *   are numbered after the highest number used ("assigned");
 * - a criterion with no text is dropped.
 * Duplicate, malformed and empty ones are reported for clarification, so
 * nobody has to guess which "AC2" a test refers to.
 */
export function finalizeCriteria(drafts: readonly CriterionDraft[]): {
  criteria: TicketAcceptanceCriterion[];
  reasons: ClarificationReason[];
} {
  const kept = drafts.filter((d) => d.text !== '');
  const used = new Set<number>();
  const owners = new Map<number, CriterionDraft>();
  for (const d of kept) {
    if (d.number !== null && !owners.has(d.number)) owners.set(d.number, d);
  }
  for (const n of owners.keys()) used.add(n);
  let next = Math.max(0, ...used) + 1;

  const duplicates: number[] = [];
  const malformed: number[] = [];
  const criteria: TicketAcceptanceCriterion[] = kept.map((d) => {
    if (d.number !== null && owners.get(d.number) === d) {
      return { id: `AC${d.number}`, idSource: 'ticket', text: d.text, line: d.line, source: d.source };
    }
    if (d.number !== null) {
      duplicates.push(d.line, owners.get(d.number)?.line ?? d.line);
    } else if (d.malformed) {
      malformed.push(d.line);
    }
    const id = `AC${next++}`;
    return { id, idSource: 'assigned', text: d.text, line: d.line, source: d.source };
  });

  const empty = drafts.filter((d) => d.text === '').map((d) => d.line);
  const problems: string[] = [];
  if (duplicates.length > 0) problems.push('duplicated');
  if (malformed.length > 0) problems.push('malformed');
  if (empty.length > 0) problems.push('without text');
  const reasons: ClarificationReason[] = [];
  if (problems.length > 0) {
    const lines = [...new Set([...duplicates, ...malformed, ...empty])].sort((a, b) => a - b);
    reasons.push({
      code: 'acceptance_criterion_ids',
      message:
        `Some acceptance criterion IDs are ${problems.join(', ')}. ` +
        'Criteria without a usable ID were numbered after the highest ID in the ticket (marked "assigned"); criteria without text were left out.',
      lines,
    });
  }
  return { criteria, reasons };
}
