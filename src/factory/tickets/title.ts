import type { TitleSource } from '../../types/index.js';
import { markdownHeading, matchListItem, truncate } from './text-structure.js';

/** First lines longer than this are not used as a title verbatim. */
export const MAX_TITLE_LENGTH = 150;
/** Length of a title shortened from the first line when no usable title exists. */
const DERIVED_TITLE_LENGTH = 80;
const TITLE_LABEL = /^[ \t]*(?:title|subject|summary)[ \t]*:[ \t]*(\S.*)$/i;

export interface TitleResult {
  readonly title: string;
  readonly source: TitleSource;
  /** Index of the line consumed as the title, if any. */
  readonly consumedIndex: number | null;
}

/**
 * The ticket's title: a markdown heading or "Title:" label on the first
 * non-blank line (explicit), that line itself when it is short prose
 * (first_line), or otherwise a shortened copy that leaves the line in the body
 * (derived, flagged for clarification).
 */
export function extractTitle(lines: readonly string[]): TitleResult {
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
