import type {
  ClarificationReason,
  RequirementSource,
  TicketAcceptanceCriterion,
  TicketClarification,
  TicketRequirement,
  TitleSource,
} from '../../types/index.js';
import {
  appendToCriterion,
  criterionDraft,
  finalizeCriteria,
  headingName,
  isAcceptanceHeading,
  isRequirementsHeading,
  splitCriterionLabel,
  stripEmphasis,
  type CriterionDraft,
} from './acceptance.js';

/**
 * Plain-text ticket parser.
 *
 * Design rules:
 * - No templates or categories: structure is inferred from generic plain-text
 *   conventions (headings, bullet/numbered lists, sentences).
 * - Never invent content: every requirement is text copied from the input,
 *   with only its list marker removed and wrapped lines joined by a space.
 * - When something cannot be extracted reliably, say so in `clarification`
 *   rather than guessing. The caller keeps the original text regardless.
 * - Large-input safe: one linear pass per line, and every regex is anchored or
 *   linear, so there is no catastrophic backtracking.
 * - Acceptance criteria are not requirements. Items under an "Acceptance
 *   criteria" (or "Definition of done", ...) heading go to
 *   `acceptanceCriteria`, keeping "AC1: ..." IDs. Only that section counts:
 *   an "AC1: ..." item anywhere else (for example "AC1: Air conditioner
 *   unit 1 ...") stays a requirement. Every other section is parsed for
 *   requirements as before.
 */

export interface ParsedTicket {
  readonly title: string;
  readonly titleSource: TitleSource;
  readonly requirements: readonly TicketRequirement[];
  /** Present only when the ticket states acceptance criteria (or has a section for them). */
  readonly acceptanceCriteria?: readonly TicketAcceptanceCriterion[];
  readonly clarification: TicketClarification;
}

/** First lines longer than this are not used as a title verbatim. */
export const MAX_TITLE_LENGTH = 150;
/** Length of a title shortened from the first line when no usable title exists. */
const DERIVED_TITLE_LENGTH = 80;
/** Tickets with fewer words than this are flagged as too short to act on. */
const MIN_WORDS = 5;
/** Longest line that can be taken as an unpunctuated section heading. */
const MAX_HEADING_LENGTH = 60;
const MAX_HEADING_WORDS = 8;
/** "Requirements:" or "Engineering constraints:" are headings; longer colon lines are lead-ins. */
const MAX_COLON_HEADING_WORDS = 3;

/** Bullet (-, *, +, •, ...), number (1. 1) (1)) or letter (a. a) (a)) marker, then text. */
const LIST_ITEM =
  /^([ \t]*)(?:([-*+•‣◦▪])|(\d{1,3})[.)]|\((\d{1,3})\)|([a-z])[.)]|\(([a-z])\))[ \t]+(\S.*)$/;
const CHECKBOX = /^\[[ xX]\][ \t]+(?=\S)/;
const TITLE_LABEL = /^[ \t]*(?:title|subject|summary)[ \t]*:[ \t]*(\S.*)$/i;
/** Requirement language. Deliberately small and generic. */
const REQUIREMENT_LANGUAGE =
  /\b(?:must|shall|should|needs? to|has to|have to|(?:is|are) required)\b/i;
/** Sentences that open with a directive are requirements too ("Do not ...", "Ensure ..."). */
const DIRECTIVE_START = /^(?:do not|don't|never|always|ensure|make sure)\b/i;

function isRequirementSentence(sentence: string): boolean {
  if (sentence.endsWith('?')) return false;
  return REQUIREMENT_LANGUAGE.test(sentence) || DIRECTIVE_START.test(sentence);
}
const QUESTION_MARK = /\?(?=\s|$)/;
/** Placeholders that mean the author has not finished the ticket. Case-sensitive on purpose. */
const UNRESOLVED_MARKER = /\b(?:TBD|TBC|TODO|FIXME)\b|\?\?/;

/**
 * Nesting precedence at equal indentation: a higher rank nests under a lower
 * one. Numbers (0) > letters (1) > lead-in lines ending in ":" (2) > bullets (3).
 */
type ListRank = 0 | 1 | 2 | 3;
const LEAD_IN_RANK: ListRank = 2;

interface ListItemMatch {
  readonly indent: number;
  readonly rank: ListRank;
  readonly text: string;
  /** The item's number, for numbered items ("3." -> 3). */
  readonly number?: number;
}

interface DraftRequirement {
  id: string;
  text: string;
  line: number;
  source: RequirementSource;
  parentId: string | undefined;
  section: string | undefined;
}

function indentWidth(line: string): number {
  let width = 0;
  for (const ch of line) {
    if (ch === ' ') width += 1;
    else if (ch === '\t') width += 4;
    else break;
  }
  return width;
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter((w) => w !== '').length;
}

export function matchListItem(line: string): ListItemMatch | null {
  const m = LIST_ITEM.exec(line);
  if (!m) return null;
  const rank: ListRank = m[2] !== undefined ? 3 : m[5] !== undefined || m[6] !== undefined ? 1 : 0;
  const body = (m[7] ?? '').trimEnd();
  const indent = indentWidth(m[1] ?? '');
  const text = body.replace(CHECKBOX, '');
  const digits = m[3] ?? m[4];
  return digits === undefined ? { indent, rank, text } : { indent, rank, text, number: Number(digits) };
}

/** Text of a markdown heading ("## Foo ##" -> "Foo"), or null. Written without regex backtracking. */
function markdownHeading(line: string): string | null {
  const lead = indentWidth(line);
  if (lead > 3) return null;
  let rest = line.trimStart();
  let level = 0;
  while (rest[level] === '#') level++;
  if (level < 1 || level > 6) return null;
  const after = rest.slice(level);
  if (after !== '' && after[0] !== ' ' && after[0] !== '\t') return null;
  rest = after.trim();
  // Strip an optional closing run of #s ("## Foo ##").
  let end = rest.length;
  while (end > 0 && rest[end - 1] === '#') end--;
  if (end < rest.length && (end === 0 || rest[end - 1] === ' ' || rest[end - 1] === '\t')) {
    rest = rest.slice(0, end).trimEnd();
  }
  return rest === '' ? null : rest;
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  let cut = text.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(' ');
  if (lastSpace > max / 2) cut = cut.slice(0, lastSpace);
  return `${cut.trimEnd()}…`;
}

interface TitleResult {
  readonly title: string;
  readonly source: TitleSource;
  /** Index of the line consumed as the title, if any. */
  readonly consumedIndex: number | null;
}

function extractTitle(lines: readonly string[]): TitleResult {
  const index = lines.findIndex((l) => l.trim() !== '');
  // acceptTicketInput guarantees non-blank input; this keeps the parser total anyway.
  if (index === -1) return { title: 'Untitled ticket', source: 'derived', consumedIndex: null };
  const line = lines[index] ?? '';
  const trimmed = line.trim();

  const heading = markdownHeading(line);
  if (heading !== null) {
    return { title: truncate(heading, MAX_TITLE_LENGTH), source: 'explicit', consumedIndex: index };
  }
  const labelled = TITLE_LABEL.exec(line);
  if (labelled?.[1] !== undefined) {
    return {
      title: truncate(labelled[1].trim(), MAX_TITLE_LENGTH),
      source: 'explicit',
      consumedIndex: index,
    };
  }

  const item = matchListItem(line);
  if (item === null && !trimmed.endsWith(':') && trimmed.length <= MAX_TITLE_LENGTH) {
    return { title: trimmed, source: 'first_line', consumedIndex: index };
  }

  // No usable title: shorten the first line for display, leave the line in the
  // body so its content is still parsed, and flag it for clarification.
  const base = item !== null ? item.text : trimmed.replace(/:$/, '');
  return { title: truncate(base, DERIVED_TITLE_LENGTH), source: 'derived', consumedIndex: null };
}

function isBlank(line: string | undefined): boolean {
  return line === undefined || line.trim() === '';
}

function isShortHeadingText(trimmed: string): boolean {
  return trimmed.length <= MAX_HEADING_LENGTH && wordCount(trimmed) <= MAX_HEADING_WORDS;
}

/** True when the next non-blank line after `i` is a list item. */
function introducesList(lines: readonly string[], i: number): boolean {
  for (let j = i + 1; j < lines.length; j++) {
    if (!isBlank(lines[j])) return matchListItem(lines[j] ?? '') !== null;
  }
  return false;
}

/**
 * A short unpunctuated line standing alone ("Objective", "Acceptance criteria")
 * that introduces what follows: preceded by a blank line (or the start) and
 * followed by a blank line, a list item, or the end.
 */
function isPlainHeading(lines: readonly string[], i: number, start: number): boolean {
  const trimmed = (lines[i] ?? '').trim();
  if (!isShortHeadingText(trimmed)) return false;
  if (/[.!?,;]$/.test(trimmed)) return false;
  const prevOk = i === start || isBlank(lines[i - 1]);
  const next = lines[i + 1];
  const nextOk = isBlank(next) || matchListItem(next ?? '') !== null;
  return prevOk && nextOk;
}

/** Short words that may stay lowercase inside a Title Case heading. */
const TITLE_CASE_MINOR_WORDS: ReadonlySet<string> = new Set([
  'a', 'an', 'and', 'as', 'at', 'by', 'for', 'from', 'in', 'into', 'of', 'on', 'or', 'per', 'the', 'to', 'via', 'vs', 'with',
]);

/** "Ticket Input", "Storage and Retrieval", "API Design": every significant word capitalised. */
function isTitleCase(text: string): boolean {
  const words = text.split(/\s+/).filter((w) => w !== '');
  if (!/\p{L}/u.test(text)) return false;
  return words.every((word, index) => {
    const first = /[\p{L}\p{N}]/u.exec(word)?.[0];
    if (first === undefined || first.toLowerCase() === first.toUpperCase()) return true; // digit or symbol
    if (first === first.toUpperCase()) return true;
    return index > 0 && TITLE_CASE_MINOR_WORDS.has(word.toLowerCase());
  });
}

/** Text of a numbered item that reads like a section name ("Ticket Input", "Storage:"). */
function isHeadingLikeItemText(raw: string, text: string): boolean {
  if (CHECKBOX.test(raw)) return false;
  const name = text.replace(/:$/, '').trimEnd();
  return (
    name !== '' &&
    isShortHeadingText(name) &&
    !/[.!?,;]$/.test(name) &&
    !REQUIREMENT_LANGUAGE.test(name) &&
    !DIRECTIVE_START.test(name) &&
    isTitleCase(name)
  );
}

/**
 * True when a numbered item at line `i` has content of its own below it: a
 * nested list (bullets, letters, or deeper numbers) or a paragraph after a
 * blank line. A line directly below without a blank is treated as wrapped text.
 */
function hasSectionBody(lines: readonly string[], i: number, indent: number): boolean {
  let blankSeen = false;
  for (let j = i + 1; j < lines.length; j++) {
    const line = lines[j] ?? '';
    if (isBlank(line)) {
      blankSeen = true;
      continue;
    }
    if (markdownHeading(line) !== null) return false;
    const item = matchListItem(line);
    if (item !== null) return item.number === undefined || item.indent > indent;
    return blankSeen;
  }
  return false;
}

/** Numbered items deeper than this are nested lists, never section headings. */
const MAX_SECTION_ITEM_INDENT = 3;

/**
 * Finds numbered lines that are section headings rather than requirements,
 * as in "1. Ticket Input" followed by that section's bullets.
 *
 * Deliberately conservative: a run of top-level numbered items (increasing
 * numbers, not interrupted by a markdown heading) is treated as headings only
 * if it has at least two items and every item is short Title Case text with no
 * closing punctuation or requirement language, and has its own body below it.
 * A list where any item fails this stays a list of requirements.
 */
function findNumberedSectionHeadings(lines: readonly string[], start: number): Set<number> {
  const headings = new Set<number>();
  let run: Array<{ index: number; qualifies: boolean }> = [];
  let runIndent = -1;
  let lastNumber = 0;

  const closeRun = () => {
    if (run.length >= 2 && run.every((r) => r.qualifies)) {
      for (const r of run) headings.add(r.index);
    }
    run = [];
    runIndent = -1;
  };

  for (let i = start; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (markdownHeading(line) !== null) {
      closeRun();
      continue;
    }
    const item = matchListItem(line);
    if (item?.number === undefined || item.indent > MAX_SECTION_ITEM_INDENT) continue;
    if (run.length > 0 && (item.indent !== runIndent || item.number <= lastNumber)) closeRun();
    const raw = line.trimStart().replace(/^\(?\d{1,3}[.)][ \t]+/, '');
    const known = !CHECKBOX.test(raw) && (isAcceptanceHeading(item.text) || isRequirementsHeading(item.text));
    run.push({
      index: i,
      qualifies: (isHeadingLikeItemText(raw, item.text) || known) && hasSectionBody(lines, i, item.indent),
    });
    runIndent = item.indent;
    lastNumber = item.number;
  }
  closeRun();
  return headings;
}

/** Splits a paragraph into sentences, returning each with its start offset. */
function splitSentences(text: string): Array<{ text: string; offset: number }> {
  const out: Array<{ text: string; offset: number }> = [];
  const boundary = /[.!?]+(?=\s)/g;
  let start = 0;
  let match: RegExpExecArray | null;
  while ((match = boundary.exec(text)) !== null) {
    const end = match.index + match[0].length;
    out.push({ text: text.slice(start, end), offset: start });
    start = end;
  }
  out.push({ text: text.slice(start), offset: start });
  return out
    .map((s) => {
      const lead = s.text.length - s.text.trimStart().length;
      return { text: s.text.trim(), offset: s.offset + lead };
    })
    .filter((s) => s.text !== '');
}

function linesMatching(lines: readonly string[], test: (trimmed: string) => boolean): number[] {
  const out: number[] = [];
  lines.forEach((line, i) => {
    if (test(line.trim())) out.push(i + 1);
  });
  return out;
}

/**
 * Parses plain ticket text into a title, requirements and clarification needs.
 * Pure and deterministic: the same text always gives the same result.
 */
export function parseTicketText(text: string): ParsedTicket {
  const lines = text.split(/\r\n|\r|\n/);
  if (lines[0]?.startsWith('﻿')) lines[0] = lines[0].slice(1);

  const titleResult = extractTitle(lines);
  const requirements: DraftRequirement[] = [];
  const nextId = () => `R${requirements.length + 1}`;

  let section: string | undefined;
  let stack: Array<{ indent: number; rank: ListRank; id: string }> = [];
  /** The item that wrapped lines are appended to: a requirement or a criterion. */
  let openItem: { target: { text: string }; indent: number; criterion?: CriterionDraft } | undefined;
  const criteria: CriterionDraft[] = [];
  let inAcceptance = false;
  let sawAcceptanceSection = false;
  /** The criterion that nested items (or items after its ":" lead-in) belong to. */
  let criterionParent: { draft: CriterionDraft; indent: number } | undefined;

  const enterSection = (name: string) => {
    section = name;
    inAcceptance = isAcceptanceHeading(name);
    if (inAcceptance) sawAcceptanceSection = true;
    criterionParent = undefined;
  };

  const addCriterion = (text: string, line: number, source: RequirementSource, indent: number): CriterionDraft => {
    const draft = criterionDraft(text, line, source);
    criteria.push(draft);
    criterionParent = { draft, indent };
    stack = [];
    return draft;
  };
  let itemContinues = false; // previous line belonged to openItem with no blank in between
  let prevBlank = true;
  let paragraph: Array<{ line: number; text: string }> = [];

  // Pops siblings and deeper entries so the stack top is the parent of a new
  // entry. At equal indentation a higher rank nests under a lower one
  // (e.g. bullets under "1.").
  const popToParent = (indent: number, rank: ListRank) => {
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      if (top === undefined) break;
      if (top.indent < indent) break;
      if (top.indent === indent && top.rank < rank) break;
      stack.pop();
    }
  };

  const flushParagraph = () => {
    if (paragraph.length === 0) return;
    const offsets: number[] = [];
    let joined = '';
    for (const part of paragraph) {
      if (joined !== '') joined += ' ';
      offsets.push(joined.length);
      joined += part.text;
    }
    // Sentences come in order, so the matching source line only moves forward.
    let partIndex = 0;
    for (const sentence of splitSentences(joined)) {
      while (partIndex + 1 < offsets.length && (offsets[partIndex + 1] ?? 0) <= sentence.offset) {
        partIndex++;
      }
      if (inAcceptance) {
        // In an acceptance criteria section every statement is a criterion.
        if (!sentence.text.endsWith('?')) addCriterion(sentence.text, paragraph[partIndex]?.line ?? 1, 'sentence', 0);
        continue;
      }
      if (!isRequirementSentence(sentence.text)) continue;
      requirements.push({
        id: nextId(),
        text: sentence.text,
        line: paragraph[partIndex]?.line ?? 1,
        source: 'sentence',
        parentId: undefined,
        section,
      });
    }
    paragraph = [];
  };

  // Start of the body: the first line after the consumed title (if any).
  const start = titleResult.consumedIndex === null ? 0 : titleResult.consumedIndex + 1;
  const numberedHeadings = findNumberedSectionHeadings(lines, start);

  for (let i = start; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const lineNo = i + 1;

    if (isBlank(line)) {
      flushParagraph();
      prevBlank = true;
      itemContinues = false;
      continue;
    }

    const item = matchListItem(line);
    if (item !== null && numberedHeadings.has(i)) {
      // "1. Ticket Input": names the section; its content follows.
      flushParagraph();
      enterSection(headingName(item.text));
      stack = [];
      openItem = undefined;
      itemContinues = false;
      prevBlank = false;
      continue;
    }
    if (item !== null && inAcceptance) {
      flushParagraph();
      const parent = criterionParent;
      const nested =
        inAcceptance &&
        parent !== undefined &&
        splitCriterionLabel(item.text) === null &&
        (item.indent > parent.indent || (parent.draft.text.endsWith(':') && item.indent >= parent.indent));
      if (nested) {
        // A detail of the criterion above ("- AC2: Navigation works:" then "  - Home").
        appendToCriterion(parent.draft, item.text, true);
        openItem = { target: parent.draft, indent: item.indent, criterion: parent.draft };
      } else {
        const draft = addCriterion(item.text, lineNo, 'list', item.indent);
        openItem = { target: draft, indent: item.indent, criterion: draft };
      }
      itemContinues = true;
      prevBlank = false;
      continue;
    }
    if (item !== null) {
      flushParagraph();
      popToParent(item.indent, item.rank);
      const req: DraftRequirement = {
        id: nextId(),
        text: item.text,
        line: lineNo,
        source: 'list',
        parentId: stack[stack.length - 1]?.id,
        section,
      };
      requirements.push(req);
      stack.push({ indent: item.indent, rank: item.rank, id: req.id });
      openItem = { target: req, indent: item.indent };
      itemContinues = true;
      prevBlank = false;
      continue;
    }

    const trimmed = line.trim();
    const mdHeading = markdownHeading(line);
    const endsWithColon = mdHeading === null && stripEmphasis(trimmed).endsWith(':');

    // In an acceptance criteria section, "AC1: ..." on a line of its own (not
    // a list item) starts a criterion.
    if (inAcceptance && mdHeading === null && splitCriterionLabel(trimmed) !== null) {
      flushParagraph();
      const draft = addCriterion(trimmed, lineNo, 'sentence', indentWidth(line));
      openItem = { target: draft, indent: indentWidth(line), criterion: draft };
      itemContinues = true;
      prevBlank = false;
      continue;
    }

    // Wrapped text of the current list item: either directly below it, or an
    // indented paragraph after a blank line. A question is never a
    // continuation: it stands on its own and is flagged for clarification.
    const wrapsItem =
      itemContinues && mdHeading === null && !endsWithColon && !trimmed.endsWith('?');
    const indentedUnderItem =
      openItem !== undefined && prevBlank && indentWidth(line) > openItem.indent;
    if (
      openItem !== undefined &&
      (wrapsItem || (indentedUnderItem && mdHeading === null && !trimmed.endsWith('?')))
    ) {
      if (openItem.criterion !== undefined) appendToCriterion(openItem.criterion, trimmed, false);
      else openItem.target.text += ` ${trimmed}`;
      itemContinues = true;
      prevBlank = false;
      continue;
    }

    // A longer line ending in ":" that introduces a list ("Create a model
    // containing:") is itself a requirement; the list items nest under it.
    const colonHeading =
      endsWithColon && (wordCount(trimmed) <= MAX_COLON_HEADING_WORDS || isAcceptanceHeading(trimmed) || isRequirementsHeading(trimmed));
    if (endsWithColon && !colonHeading && introducesList(lines, i) && inAcceptance) {
      // "The page shows:" followed by a list: one criterion with its items.
      flushParagraph();
      addCriterion(trimmed, lineNo, 'sentence', indentWidth(line));
      openItem = undefined;
      itemContinues = false;
      prevBlank = false;
      continue;
    }
    if (endsWithColon && !colonHeading && introducesList(lines, i)) {
      flushParagraph();
      const indent = indentWidth(line);
      popToParent(indent, LEAD_IN_RANK);
      const req: DraftRequirement = {
        id: nextId(),
        text: trimmed,
        line: lineNo,
        source: 'sentence',
        parentId: stack[stack.length - 1]?.id,
        section,
      };
      requirements.push(req);
      stack.push({ indent, rank: LEAD_IN_RANK, id: req.id });
      openItem = undefined;
      itemContinues = false;
      prevBlank = false;
      continue;
    }

    if (mdHeading !== null || colonHeading || (!endsWithColon && isPlainHeading(lines, i, start))) {
      flushParagraph();
      enterSection(mdHeading ?? headingName(trimmed));
      stack = [];
      openItem = undefined;
      itemContinues = false;
      prevBlank = false;
      continue;
    }

    // Ordinary prose: ends any list, and is scanned for requirement sentences
    // (or, in an acceptance criteria section, read as criteria).
    stack = [];
    openItem = undefined;
    criterionParent = undefined;
    itemContinues = false;
    prevBlank = false;
    paragraph.push({ line: lineNo, text: trimmed });
  }
  flushParagraph();

  const settled = finalizeCriteria(criteria);
  const reasons: ClarificationReason[] = [];
  if (titleResult.source === 'derived') {
    reasons.push({
      code: 'missing_title',
      message:
        'No clear title was found; the title shown was shortened from the first line of the ticket.',
    });
  }
  if (requirements.length === 0) {
    reasons.push({
      code: 'no_requirements',
      message:
        'No individual requirements could be identified (no list items, and no sentences with "must", "should", "needs to", "do not", "ensure" or similar). The original text is preserved.',
    });
  }
  if (wordCount(text) < MIN_WORDS) {
    reasons.push({
      code: 'too_short',
      message: `The ticket has fewer than ${MIN_WORDS} words, which is too little to act on.`,
    });
  }
  const markerLines = linesMatching(lines, (t) => UNRESOLVED_MARKER.test(t));
  if (markerLines.length > 0) {
    reasons.push({
      code: 'unresolved_markers',
      message: 'The ticket contains placeholders such as TBD, TODO or "??".',
      lines: markerLines,
    });
  }
  if (sawAcceptanceSection && criteria.length === 0) {
    reasons.push({
      code: 'empty_acceptance_criteria',
      message: 'The ticket has an acceptance criteria section, but it lists no criteria.',
    });
  }
  reasons.push(...settled.reasons);
  // A "?" ending a word marks a question anywhere in the line ("Which one? TBD"),
  // but not inside URLs or code ("/search?q=1").
  const questionLines = linesMatching(lines, (t) => QUESTION_MARK.test(t));
  if (questionLines.length > 0) {
    reasons.push({
      code: 'open_questions',
      message: 'The ticket contains open questions that need answers.',
      lines: questionLines,
    });
  }

  return {
    title: titleResult.title,
    titleSource: titleResult.source,
    requirements: requirements.map(toRequirement),
    ...(sawAcceptanceSection || criteria.length > 0 ? { acceptanceCriteria: settled.criteria } : {}),
    clarification: { required: reasons.length > 0, reasons },
  };
}

function toRequirement(draft: DraftRequirement): TicketRequirement {
  return {
    id: draft.id,
    text: draft.text,
    line: draft.line,
    source: draft.source,
    ...(draft.parentId !== undefined ? { parentId: draft.parentId } : {}),
    ...(draft.section !== undefined ? { section: draft.section } : {}),
  };
}
