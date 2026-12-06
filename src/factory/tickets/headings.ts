import { isAcceptanceHeading, isRequirementsHeading } from './acceptance.js';
import {
  CHECKBOX,
  DIRECTIVE_START,
  REQUIREMENT_LANGUAGE,
  isBlank,
  markdownHeading,
  matchListItem,
  wordCount,
} from './text-structure.js';

/** Longest line that can be taken as an unpunctuated section heading. */
const MAX_HEADING_LENGTH = 60;
const MAX_HEADING_WORDS = 8;
/** "Requirements:" or "Engineering constraints:" are headings; longer colon lines are lead-ins. */
export const MAX_COLON_HEADING_WORDS = 3;
/** Numbered items deeper than this are nested lists, never section headings. */
const MAX_SECTION_ITEM_INDENT = 3;

/** Short words that may stay lowercase inside a Title Case heading. */
const TITLE_CASE_MINOR_WORDS: ReadonlySet<string> = new Set([
  'a', 'an', 'and', 'as', 'at', 'by', 'for', 'from', 'in', 'into', 'of', 'on', 'or', 'per', 'the', 'to', 'via', 'vs', 'with',
]);

function isShortHeadingText(trimmed: string): boolean {
  return trimmed.length <= MAX_HEADING_LENGTH && wordCount(trimmed) <= MAX_HEADING_WORDS;
}

/** True when the next non-blank line after `i` is a list item. */
export function introducesList(lines: readonly string[], i: number): boolean {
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
export function isPlainHeading(lines: readonly string[], i: number, start: number): boolean {
  const trimmed = (lines[i] ?? '').trim();
  if (!isShortHeadingText(trimmed)) return false;
  if (/[.!?,;]$/.test(trimmed)) return false;
  const prevOk = i === start || isBlank(lines[i - 1]);
  const next = lines[i + 1];
  const nextOk = isBlank(next) || matchListItem(next ?? '') !== null;
  return prevOk && nextOk;
}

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
export function findNumberedSectionHeadings(lines: readonly string[], start: number): Set<number> {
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
