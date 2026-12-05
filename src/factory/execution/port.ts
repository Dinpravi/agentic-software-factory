import type {
  ExecutionFailureKind,
  ExecutionReport,
  ExecutionUsage,
  ImplementationPlan,
  Result,
  Ticket,
} from '../../types/index.js';

/** What a provider is asked to execute. Everything here has been validated. */
export interface ExecutionRequest {
  readonly ticket: Ticket;
  /** A validated plan with status "ready". */
  readonly plan: ImplementationPlan;
  /** Canonical (symlink-free) workspace path. The provider must work only here. */
  readonly workspaceDir: string;
  /** Aborting must stop the provider (and any process it started). */
  readonly signal?: AbortSignal;
}

/** A provider's expected failure, returned rather than thrown. */
export interface ExecutionProviderError {
  readonly kind: ExecutionFailureKind;
  readonly message: string;
  readonly retryable: boolean;
}

export interface ExecutionProviderOutput {
  /** The provider's completion report. Untrusted: validated and reconciled by the service. */
  readonly report: ExecutionReport;
  /** Provider observations for humans, e.g. tool calls that were denied. */
  readonly notes: readonly string[];
  /** Usage and cost the provider reported, if any. Untrusted: sanitised by the service. */
  readonly usage?: ExecutionUsage;
}

/**
 * Something that implements a plan by changing files in the workspace.
 *
 * Implementations: the Claude Code executor in `src/adapters/claude-code`.
 *
 * Contract:
 * - Change files only inside `workspaceDir`; never anywhere else.
 * - Return a structured report of what was done per plan step. The service
 *   never trusts it: it compares the report with the changes it observes in
 *   the workspace, and decides the final status itself.
 * - Return `{ ok: false }` for expected failures. Throwing is tolerated and
 *   reported as an unexpected error.
 * - Even after a failure, the service records what changed in the workspace.
 */
export interface ExecutionPort {
  readonly name: string;
  execute(request: ExecutionRequest): Promise<Result<ExecutionProviderOutput, ExecutionProviderError>>;
}
