/**
 * Ticket model. Types and constant tables only; no behaviour.
 */

/** Lifecycle states a ticket can be in. */
export const TICKET_STATUSES = [
  'new',
  'needs_clarification',
  'in_progress',
  'done',
  'failed',
] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

/** Version of the stored ticket JSON shape. Bump on breaking changes. */
export const TICKET_SCHEMA_VERSION = 1;

/** Where a requirement was found in the original text. */
export type RequirementSource =
  /** A bullet, numbered or lettered list item. */
  | 'list'
  /** A prose sentence using requirement language ("must", "should", ...). */
  | 'sentence';

export interface TicketRequirement {
  /** Stable within a ticket: "R1", "R2", ... in order of appearance. */
  readonly id: string;
  /**
   * The requirement text exactly as written, minus its list marker. Wrapped
   * lines are joined with single spaces; no words are added or changed.
   */
  readonly text: string;
  /** 1-based line in the original description where the requirement starts. */
  readonly line: number;
  readonly source: RequirementSource;
  /** Id of the enclosing list item, when nested. */
  readonly parentId?: string;
  /** Text of the nearest heading above the requirement, if any. */
  readonly section?: string;
}

/**
 * An acceptance criterion the ticket states itself, under an "Acceptance
 * criteria" (or "Definition of done", ...) heading. Kept apart from
 * requirements: it says how the work is checked, not what to build.
 */
export interface TicketAcceptanceCriterion {
  /** "AC1", "AC2", ...: the ticket's own ID ("AC-1" and "ac1" become "AC1"), or an assigned one (see idSource). */
  readonly id: string;
  /**
   * "ticket": the ID was written in the ticket. "assigned": the ticket gave no
   * usable ID (none, malformed or duplicate), so the parser numbered it after
   * the highest ID the ticket uses.
   */
  readonly idSource: 'ticket' | 'assigned';
  /**
   * The criterion text exactly as written, minus its list marker and ID label.
   * Wrapped lines are joined with a space; nested items with "; ".
   */
  readonly text: string;
  /** 1-based line in the original description where the criterion starts. */
  readonly line: number;
  readonly source: RequirementSource;
}

export const ACCEPTANCE_CRITERION_ID_SOURCES = ['ticket', 'assigned'] as const;

export type ClarificationCode =
  | 'missing_title'
  | 'no_requirements'
  | 'too_short'
  | 'unresolved_markers'
  | 'open_questions'
  /** An acceptance criteria section exists but lists nothing. */
  | 'empty_acceptance_criteria'
  /** Acceptance criterion IDs that are duplicated or malformed. */
  | 'acceptance_criterion_ids';

export interface ClarificationReason {
  readonly code: ClarificationCode;
  readonly message: string;
  /** 1-based lines in the original description that triggered the reason. */
  readonly lines?: readonly number[];
}

export interface TicketClarification {
  readonly required: boolean;
  readonly reasons: readonly ClarificationReason[];
}

/**
 * Optional, free-form classification. The parser never fills this in: there
 * are no built-in categories. Later stages (or people) may attach it.
 */
export interface TicketClassification {
  readonly category?: string;
  readonly labels?: readonly string[];
  /** Who or what produced the classification, e.g. "manual" or a model name. */
  readonly source?: string;
}

export type TitleSource =
  /** A markdown heading or a "Title:"/"Subject:"/"Summary:" line. */
  | 'explicit'
  /** The first line of the ticket. */
  | 'first_line'
  /** Shortened from the first line because no usable title was found. */
  | 'derived';

export interface Ticket {
  readonly schemaVersion: typeof TICKET_SCHEMA_VERSION;
  readonly id: string;
  readonly title: string;
  readonly titleSource: TitleSource;
  /** The original ticket text, byte-for-byte as received. */
  readonly description: string;
  readonly requirements: readonly TicketRequirement[];
  /**
   * Acceptance criteria stated in the ticket, never counted as requirements.
   * Absent when the ticket states none (tickets parsed before this field
   * existed, or without an acceptance criteria section); the planner then
   * derives criteria from the requirements. Present but empty when the
   * section exists and lists nothing.
   */
  readonly acceptanceCriteria?: readonly TicketAcceptanceCriterion[];
  readonly status: TicketStatus;
  /** ISO 8601 UTC timestamp, e.g. "2026-12-05T09:30:00.000Z". */
  readonly createdAt: string;
  readonly clarification: TicketClarification;
  readonly classification?: TicketClassification;
}

/** A field-level validation problem. `path` uses dot/bracket notation. */
export interface ValidationIssue {
  readonly path: string;
  readonly message: string;
}
