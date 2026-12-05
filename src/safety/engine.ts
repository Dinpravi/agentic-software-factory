import type { ImplementationPlan, SafetyAssessment, SafetyFinding, SafetyOperation, Ticket } from '../types/index.js';
import { evaluateOperation } from './operations.js';
import { SAFETY_POLICIES, type SafetyPolicy } from './policy.js';
import { assessTicketSafety } from './ticket-assessment.js';

/**
 * The Safety Engine: one entry point for the factory's safety policy.
 * Pure and independent of Claude Code: it never touches the file system,
 * processes or the network, so it is injected where decisions are needed
 * (execution, validation, the Claude Code adapters) and replaced in tests.
 */
export interface SafetyEngine {
  /** Every policy the factory enforces, with where it is enforced. */
  readonly policies: readonly SafetyPolicy[];
  /** Ticket-level assessment, before execution. */
  assessTicket(ticket: Ticket, plan?: ImplementationPlan): SafetyAssessment;
  /** Decision for a single operation. Unknown operations are blocked. */
  evaluate(operation: SafetyOperation): SafetyFinding;
}

export interface SafetyEngineOptions {
  /** Hosts of approved external integrations. None exist today, so the default is empty. */
  readonly approvedHosts?: readonly string[];
}

export function createSafetyEngine(options: SafetyEngineOptions = {}): SafetyEngine {
  const approvedHosts = [...(options.approvedHosts ?? [])];
  return {
    policies: SAFETY_POLICIES,
    assessTicket: (ticket, plan) => assessTicketSafety(ticket, plan, { approvedHosts }),
    evaluate: (operation) => evaluateOperation(operation, { approvedHosts }),
  };
}

/** The engine with the default policy (no approved integrations). */
export const defaultSafetyEngine: SafetyEngine = createSafetyEngine();
