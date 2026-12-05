import type {
  PlanDraft,
  PlanMethod,
  PlatformAreaDefinition,
  Result,
  Ticket,
} from '../../types/index.js';

/** What a provider is asked to plan. The ticket has already been validated. */
export interface PlanningRequest {
  readonly ticket: Ticket;
  /** The areas a provider may classify into (always PLATFORM_AREAS today). */
  readonly platformAreas: readonly PlatformAreaDefinition[];
  /** Lets the caller cancel a slow provider (for example, a model call). */
  readonly signal?: AbortSignal;
}

/** A provider's expected failure, returned rather than thrown. */
export interface PlannerProviderError {
  readonly message: string;
  /** True when trying again later might succeed (timeouts, rate limits). */
  readonly retryable: boolean;
}

/**
 * A source of implementation plans.
 *
 * Implementations: the deterministic `createRuleBasedPlanner` in this module,
 * and later a Claude-backed provider (Ticket 4), which would live in
 * `src/adapters` because it talks to the outside world and be injected by the
 * CLI.
 *
 * Contract:
 * - Return a {@link PlanDraft}. The planner service treats it as untrusted:
 *   it validates the draft against the ticket and rejects anything malformed,
 *   so a model provider may return parsed JSON as-is.
 * - Do not decide readiness. The service derives `status` and `clarification`.
 * - Cite ticket requirement IDs ("R1") for steps and dependencies (at least
 *   one each); do not invent business requirements. Acceptance criteria:
 *   when the ticket states its own (`ticket.acceptanceCriteria`), return
 *   exactly those, with the same IDs and text, each citing the requirements
 *   it checks or none when no requirement reliably matches. Otherwise derive
 *   them from requirements, each citing at least one.
 * - Return `{ ok: false }` for expected failures (unavailable, timeout,
 *   refusal). Throwing is tolerated and reported as a provider failure.
 * - Never execute steps, write files or change the project while planning.
 */
export interface PlannerPort {
  /** Short identifier recorded in the plan, e.g. "rule-based". */
  readonly name: string;
  /** "rule_based" for deterministic logic, "model" for an AI model. */
  readonly method: PlanMethod;
  plan(request: PlanningRequest): Promise<Result<PlanDraft, PlannerProviderError>>;
}
