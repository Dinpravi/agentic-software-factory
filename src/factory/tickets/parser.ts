import type {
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
import { clarificationReasons } from './clarification.js';
import { findNumberedSectionHeadings, introducesList, isPlainHeading, MAX_COLON_HEADING_WORDS } from './headings.js';
import {
  LEAD_IN_RANK,
  indentWidth,
  isBlank,
  isRequirementSentence,
  markdownHeading,
  matchListItem,
  splitSentences,
  wordCount,
  type ListRank,
} from './text-structure.js';
import { extractTitle } from './title.js';

export { matchListItem } from './text-structure.js';
export { MAX_TITLE_LENGTH } from './title.js';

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
 *
 * Module layout: text-structure.ts (lines, lists, sentences), title.ts,
 * headings.ts (section headings), clarification.ts (reasons) and
 * acceptance.ts (criteria); this module runs the single pass over the lines.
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

interface DraftRequirement {
  id: string;
  text: string;
  line: number;
  source: RequirementSource;
  parentId: string | undefined;
  section: string | undefined;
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
  const reasons = clarificationReasons({
    text,
    lines,
    titleSource: titleResult.source,
    requirementCount: requirements.length,
    sawAcceptanceSection,
    criterionCount: criteria.length,
    criteriaReasons: settled.reasons,
  });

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
