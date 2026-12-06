/**
 * Line-level building blocks of the plain-text ticket parser: list items,
 * markdown headings, indentation, sentences and requirement language.
 * Every regex is anchored or linear, so there is no catastrophic backtracking.
 */

/** Bullet (-, *, +, •, ...), number (1. 1) (1)) or letter (a. a) (a)) marker, then text. */
const LIST_ITEM =
  /^([ \t]*)(?:([-*+•‣◦▪])|(\d{1,3})[.)]|\((\d{1,3})\)|([a-z])[.)]|\(([a-z])\))[ \t]+(\S.*)$/;
export const CHECKBOX = /^\[[ xX]\][ \t]+(?=\S)/;
/** Requirement language. Deliberately small and generic. */
export const REQUIREMENT_LANGUAGE =
  /\b(?:must|shall|should|needs? to|has to|have to|(?:is|are) required)\b/i;
/** Sentences that open with a directive are requirements too ("Do not ...", "Ensure ..."). */
export const DIRECTIVE_START = /^(?:do not|don't|never|always|ensure|make sure)\b/i;

export function isRequirementSentence(sentence: string): boolean {
  if (sentence.endsWith('?')) return false;
  return REQUIREMENT_LANGUAGE.test(sentence) || DIRECTIVE_START.test(sentence);
}

/**
 * Nesting precedence at equal indentation: a higher rank nests under a lower
 * one. Numbers (0) > letters (1) > lead-in lines ending in ":" (2) > bullets (3).
 */
export type ListRank = 0 | 1 | 2 | 3;
export const LEAD_IN_RANK: ListRank = 2;

export interface ListItemMatch {
  readonly indent: number;
  readonly rank: ListRank;
  readonly text: string;
  /** The item's number, for numbered items ("3." -> 3). */
  readonly number?: number;
}

export function indentWidth(line: string): number {
  let width = 0;
  for (const ch of line) {
    if (ch === ' ') width += 1;
    else if (ch === '\t') width += 4;
    else break;
  }
  return width;
}

export function wordCount(text: string): number {
  return text.split(/\s+/).filter((w) => w !== '').length;
}

export function isBlank(line: string | undefined): boolean {
  return line === undefined || line.trim() === '';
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
export function markdownHeading(line: string): string | null {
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

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  let cut = text.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(' ');
  if (lastSpace > max / 2) cut = cut.slice(0, lastSpace);
  return `${cut.trimEnd()}…`;
}

/** Splits a paragraph into sentences, returning each with its start offset. */
export function splitSentences(text: string): Array<{ text: string; offset: number }> {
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

/** 1-based numbers of the lines whose trimmed text passes `test`. */
export function linesMatching(lines: readonly string[], test: (trimmed: string) => boolean): number[] {
  const out: number[] = [];
  lines.forEach((line, i) => {
    if (test(line.trim())) out.push(i + 1);
  });
  return out;
}
