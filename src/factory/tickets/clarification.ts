import type { ClarificationReason, TitleSource } from '../../types/index.js';
import { linesMatching, wordCount } from './text-structure.js';

/** Tickets with fewer words than this are flagged as too short to act on. */
const MIN_WORDS = 5;
const QUESTION_MARK = /\?(?=\s|$)/;
/** Placeholders that mean the author has not finished the ticket. Case-sensitive on purpose. */
const UNRESOLVED_MARKER = /\b(?:TBD|TBC|TODO|FIXME)\b|\?\?/;

export interface ClarificationFacts {
  readonly text: string;
  readonly lines: readonly string[];
  readonly titleSource: TitleSource;
  readonly requirementCount: number;
  readonly sawAcceptanceSection: boolean;
  readonly criterionCount: number;
  /** Reasons found while settling acceptance criteria IDs. */
  readonly criteriaReasons: readonly ClarificationReason[];
}

/**
 * Why a parsed ticket needs clarification, in a fixed order. Flags what could
 * not be extracted reliably instead of guessing; an empty list means none.
 */
export function clarificationReasons(facts: ClarificationFacts): ClarificationReason[] {
  const reasons: ClarificationReason[] = [];
  if (facts.titleSource === 'derived') {
    reasons.push({
      code: 'missing_title',
      message:
        'No clear title was found; the title shown was shortened from the first line of the ticket.',
    });
  }
  if (facts.requirementCount === 0) {
    reasons.push({
      code: 'no_requirements',
      message:
        'No individual requirements could be identified (no list items, and no sentences with "must", "should", "needs to", "do not", "ensure" or similar). The original text is preserved.',
    });
  }
  if (wordCount(facts.text) < MIN_WORDS) {
    reasons.push({
      code: 'too_short',
      message: `The ticket has fewer than ${MIN_WORDS} words, which is too little to act on.`,
    });
  }
  const markerLines = linesMatching(facts.lines, (t) => UNRESOLVED_MARKER.test(t));
  if (markerLines.length > 0) {
    reasons.push({
      code: 'unresolved_markers',
      message: 'The ticket contains placeholders such as TBD, TODO or "??".',
      lines: markerLines,
    });
  }
  if (facts.sawAcceptanceSection && facts.criterionCount === 0) {
    reasons.push({
      code: 'empty_acceptance_criteria',
      message: 'The ticket has an acceptance criteria section, but it lists no criteria.',
    });
  }
  reasons.push(...facts.criteriaReasons);
  // A "?" ending a word marks a question anywhere in the line ("Which one? TBD"),
  // but not inside URLs or code ("/search?q=1").
  const questionLines = linesMatching(facts.lines, (t) => QUESTION_MARK.test(t));
  if (questionLines.length > 0) {
    reasons.push({
      code: 'open_questions',
      message: 'The ticket contains open questions that need answers.',
      lines: questionLines,
    });
  }
  return reasons;
}
