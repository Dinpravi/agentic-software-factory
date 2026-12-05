import type { ClockPort } from '../../adapters/clock.js';
import {
  PLAN_SCHEMA_VERSION,
  PLATFORM_AREAS,
  type ImplementationPlan,
  type PlanClarificationCode,
  type PlanDraft,
  type Result,
  type Ticket,
} from '../../types/index.js';
import { invalidPlan, providerFailed, type PlannerError } from './errors.js';
import { validatePlannerInput } from './input-validation.js';
import { requiredClarificationCodes, validateImplementationPlan, validatePlanDraft } from './plan-validation.js';
import type { PlannerPort } from './port.js';

export interface PlannerDeps {
  readonly provider: PlannerPort;
  readonly clock: ClockPort;
}

export interface PlanOptions {
  readonly signal?: AbortSignal;
}

const CLARIFICATION_MESSAGES: Readonly<Record<PlanClarificationCode, string>> = {
  ticket_needs_clarification: 'The ticket itself is flagged for clarification; see its clarification reasons.',
  no_requirements: 'The ticket has no identified requirements to plan from.',
  no_implementation_steps: 'The plan has no implementation steps.',
  no_acceptance_criteria: 'The plan has no acceptance criteria derived from the ticket requirements.',
  unresolved_questions: 'The plan has unresolved questions that need answers before work starts.',
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Reads a provider result defensively: a provider written in plain JS could return anything. */
function asProviderResult(value: unknown):
  | { kind: 'ok'; draft: unknown }
  | { kind: 'error'; message: string; retryable: boolean }
  | { kind: 'malformed' } {
  if (typeof value !== 'object' || value === null) return { kind: 'malformed' };
  const result = value as { ok?: unknown; value?: unknown; error?: unknown };
  if (result.ok === true) return { kind: 'ok', draft: result.value };
  if (result.ok !== false) return { kind: 'malformed' };
  const error = (typeof result.error === 'object' && result.error !== null ? result.error : {}) as {
    message?: unknown;
    retryable?: unknown;
  };
  return {
    kind: 'error',
    message: typeof error.message === 'string' && error.message !== '' ? error.message : 'no error message given',
    retryable: error.retryable === true,
  };
}

/**
 * Plans a ticket: validates the input, asks the provider for a draft,
 * validates the draft against the ticket, then decides readiness itself and
 * validates the finished plan.
 *
 * Planning has no side effects: it never executes steps, never writes files
 * and talks to nothing except the injected provider. Expected failures are
 * returned as results; nothing a provider does (including throwing) escapes.
 */
export async function planTicket(
  input: unknown,
  deps: PlannerDeps,
  options: PlanOptions = {},
): Promise<Result<ImplementationPlan, PlannerError>> {
  const checked = validatePlannerInput(input);
  if (!checked.ok) return checked;
  const ticket = checked.value;
  const { provider } = deps;

  let raw: unknown;
  try {
    // The provider gets its own copy, so it cannot alter the caller's ticket.
    raw = await provider.plan({
      ticket: structuredClone(ticket),
      platformAreas: PLATFORM_AREAS,
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch (error) {
    return { ok: false, error: providerFailed(provider.name, `threw an error: ${errorText(error)}`, false) };
  }

  const result = asProviderResult(raw);
  if (result.kind === 'malformed') {
    return { ok: false, error: invalidPlan(provider.name, [{ path: '', message: 'provider did not return a result object' }]) };
  }
  if (result.kind === 'error') {
    return { ok: false, error: providerFailed(provider.name, result.message, result.retryable) };
  }

  // Copy before validating, so a provider cannot change the draft afterwards;
  // values that cannot be copied (functions, symbols) are malformed anyway.
  let draftCopy: unknown;
  try {
    draftCopy = structuredClone(result.draft);
  } catch (error) {
    return { ok: false, error: invalidPlan(provider.name, [{ path: '', message: `not plain data: ${errorText(error)}` }]) };
  }
  const draft = validatePlanDraft(draftCopy, ticket);
  if (!draft.ok) return { ok: false, error: invalidPlan(provider.name, draft.error) };

  const plan = buildPlan(ticket, draft.value, deps);
  const final = validateImplementationPlan(plan, { ticket });
  if (!final.ok) {
    return {
      ok: false,
      error: { code: 'invalid_plan', message: 'The planner produced an invalid plan.', issues: final.error },
    };
  }
  return final;
}

function buildPlan(ticket: Ticket, draft: PlanDraft, deps: PlannerDeps): ImplementationPlan {
  const codes = requiredClarificationCodes(
    {
      ticketStatus: ticket.status,
      ticketNeedsClarification: ticket.clarification.required,
      requirementCount: ticket.requirements.length,
    },
    draft,
  );
  const now = deps.clock.now();
  return {
    schemaVersion: PLAN_SCHEMA_VERSION,
    ticket: { id: ticket.id, title: ticket.title, status: ticket.status, createdAt: ticket.createdAt },
    summary: draft.summary,
    platformAreas: draft.platformAreas,
    complexity: draft.complexity,
    steps: draft.steps,
    acceptanceCriteria: draft.acceptanceCriteria,
    dependencies: draft.dependencies,
    assumptions: draft.assumptions,
    risks: draft.risks,
    unresolvedQuestions: draft.unresolvedQuestions,
    clarification: {
      required: codes.length > 0,
      reasons: codes.map((code) => ({ code, message: CLARIFICATION_MESSAGES[code] })),
    },
    status: codes.length > 0 ? 'needs_clarification' : 'ready',
    // An invalid clock reading is caught by the final validation, not thrown.
    createdAt: Number.isNaN(now.getTime()) ? 'invalid date' : now.toISOString(),
    generatedBy: { provider: deps.provider.name, method: deps.provider.method },
  };
}
