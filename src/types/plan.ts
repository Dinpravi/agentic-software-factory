/**
 * Implementation plan model produced by the requirement planner.
 * Types and constant tables only; no behaviour.
 */
import type { Ticket } from './ticket.js';

/** Version of the plan JSON shape. Bump on breaking changes. */
export const PLAN_SCHEMA_VERSION = 1;

/** The 10 PULS platform areas. `id` is stable and used in plans; `label` is for people. */
export const PLATFORM_AREAS = [
  { id: 'website_pages', label: 'Website & Pages' },
  { id: 'content', label: 'Content' },
  { id: 'product_data', label: 'Product Data' },
  { id: 'search_ai_assistant', label: 'Search & AI Assistant' },
  { id: 'leads_crm', label: 'Leads & CRM' },
  { id: 'customer_login', label: 'Customer Login' },
  { id: 'documents', label: 'Documents' },
  { id: 'prices_stock', label: 'Prices & Stock' },
  { id: 'webshop', label: 'Webshop' },
  { id: 'operations_security', label: 'Operations & Security' },
] as const;
export type PlatformAreaId = (typeof PLATFORM_AREAS)[number]['id'];
export type PlatformAreaDefinition = (typeof PLATFORM_AREAS)[number];

export const CONFIDENCE_LEVELS = ['high', 'medium', 'low'] as const;
export type Confidence = (typeof CONFIDENCE_LEVELS)[number];

export const COMPLEXITY_LEVELS = ['low', 'medium', 'high', 'unknown'] as const;
export type ComplexityLevel = (typeof COMPLEXITY_LEVELS)[number];

export const PLAN_STATUSES = ['ready', 'needs_clarification'] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

/** How a plan was produced. A rule-based plan must never be presented as model reasoning. */
export const PLAN_METHODS = ['rule_based', 'model'] as const;
export type PlanMethod = (typeof PLAN_METHODS)[number];

/** The ticket a plan was made for. Copied from the ticket, never altered. */
export type TicketReference = Pick<Ticket, 'id' | 'title' | 'status' | 'createdAt'>;

/** One platform area a ticket touches, with the evidence for it. */
export interface PlatformAreaAssessment {
  readonly area: PlatformAreaId;
  readonly confidence: Confidence;
  /** Why this area was chosen. */
  readonly rationale: string;
  /** Ticket requirements that point to this area (may be empty). */
  readonly requirementIds: readonly string[];
}

/**
 * Optional, multi-valued classification. No areas means "unknown"; several
 * areas means a cross-area ticket. `primary`, when set, is one of `areas`.
 */
export interface PlatformClassification {
  readonly areas: readonly PlatformAreaAssessment[];
  readonly primary?: PlatformAreaId;
}

/** An estimate, not a measurement. `rationale` explains how it was reached. */
export interface ComplexityEstimate {
  readonly level: ComplexityLevel;
  readonly rationale: string;
}

export interface ImplementationStep {
  /** "S1", "S2", ... unique within the plan. */
  readonly id: string;
  readonly description: string;
  /** Ticket requirements this step implements. At least one. */
  readonly requirementIds: readonly string[];
  /** Earlier steps that must be done first. Only earlier steps, so there are no cycles. */
  readonly dependsOn: readonly string[];
}

export interface AcceptanceCriterion {
  /** "AC1", "AC2", ... */
  readonly id: string;
  readonly description: string;
  /** Ticket requirements the criterion is derived from. At least one. */
  readonly requirementIds: readonly string[];
}

/** Something the work depends on, stated or implied by the ticket. */
export interface PlanDependency {
  /** "D1", "D2", ... */
  readonly id: string;
  readonly description: string;
  /** Requirements that support this dependency. At least one: no unsupported dependencies. */
  readonly requirementIds: readonly string[];
}

export interface PlanAssumption {
  /** "A1", "A2", ... */
  readonly id: string;
  readonly description: string;
}

export interface PlanRisk {
  /** "K1", "K2", ... */
  readonly id: string;
  readonly description: string;
  readonly requirementIds: readonly string[];
}

export interface UnresolvedQuestion {
  /** "Q1", "Q2", ... */
  readonly id: string;
  readonly question: string;
  /** 1-based lines in the ticket description that raised the question, if any. */
  readonly lines?: readonly number[];
}

/**
 * The part of a plan a provider decides. The planner service adds the ticket
 * reference, timestamp, provider identity, clarification and status.
 */
export interface PlanDraft {
  readonly summary: string;
  readonly platformAreas: PlatformClassification;
  readonly complexity: ComplexityEstimate;
  readonly steps: readonly ImplementationStep[];
  readonly acceptanceCriteria: readonly AcceptanceCriterion[];
  readonly dependencies: readonly PlanDependency[];
  readonly assumptions: readonly PlanAssumption[];
  readonly risks: readonly PlanRisk[];
  readonly unresolvedQuestions: readonly UnresolvedQuestion[];
}

export const PLAN_CLARIFICATION_CODES = [
  /** The ticket itself was flagged by the parser. */
  'ticket_needs_clarification',
  'no_requirements',
  'no_implementation_steps',
  'no_acceptance_criteria',
  'unresolved_questions',
] as const;
export type PlanClarificationCode = (typeof PLAN_CLARIFICATION_CODES)[number];

export interface PlanClarificationReason {
  readonly code: PlanClarificationCode;
  readonly message: string;
}

export interface PlanClarification {
  readonly required: boolean;
  readonly reasons: readonly PlanClarificationReason[];
}

export interface PlanProvenance {
  /** Provider name, e.g. "rule-based". */
  readonly provider: string;
  readonly method: PlanMethod;
}

export interface ImplementationPlan extends PlanDraft {
  readonly schemaVersion: typeof PLAN_SCHEMA_VERSION;
  readonly ticket: TicketReference;
  readonly clarification: PlanClarification;
  /** "ready" only when nothing required is missing; see PlanClarification. */
  readonly status: PlanStatus;
  /** ISO 8601 UTC timestamp. */
  readonly createdAt: string;
  readonly generatedBy: PlanProvenance;
}
