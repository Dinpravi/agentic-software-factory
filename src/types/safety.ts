/**
 * Safety Engine model. Types and constant tables only; no behaviour.
 */

/** Outcomes of a safety decision, from least to most restrictive. */
export const SAFETY_DECISIONS = ['allowed', 'requires_review', 'blocked'] as const;
export type SafetyDecision = (typeof SAFETY_DECISIONS)[number];

/** Identifiers of the central safety policies (see src/safety/policy.ts). */
export const SAFETY_POLICY_IDS = [
  'workspace.location',
  'workspace.symlinks',
  'workspace.metadata',
  'paths.traversal',
  'files.sensitive',
  'files.secrets',
  'files.protected',
  'files.review',
  'claude.permissions',
  'process.execution',
  'tests.execution',
  'packages.install',
  'network.external',
  'ticket.credentials',
  'ticket.protected_files',
  'ticket.outside_workspace',
  'ticket.commands',
  'ticket.packages',
  'ticket.production',
  'ticket.email',
  'ticket.external_services',
  'operation.unknown',
] as const;
export type SafetyPolicyId = (typeof SAFETY_POLICY_IDS)[number];

/** One policy decision: which policy, what it decided, why, and what to do about it. */
export interface SafetyFinding {
  readonly policyId: SafetyPolicyId;
  readonly decision: SafetyDecision;
  readonly reason: string;
  /** The file, operation, requirement ("R2"), plan item ("plan S1") or host concerned. */
  readonly target?: string;
  /** What a person must do to resolve it. Present unless the decision is "allowed". */
  readonly action?: string;
}

/** The combined decision for a ticket (and its plan): the most restrictive finding wins. */
export interface SafetyAssessment {
  readonly decision: SafetyDecision;
  readonly summary: string;
  /** Findings that are not "allowed", most restrictive first. Empty when allowed. */
  readonly findings: readonly SafetyFinding[];
}

/** The safety assessment recorded in an execution result. */
export interface ExecutionSafety extends SafetyAssessment {
  /** True when a "requires_review" assessment was accepted explicitly (--accept-review). */
  readonly reviewAccepted: boolean;
}

/** Roles in which the factory runs Claude Code. */
export const CLAUDE_ROLES = ['version', 'planning', 'execution'] as const;
export type ClaudeRole = (typeof CLAUDE_ROLES)[number];

/** An operation the factory (or something it starts) wants to perform. */
export type SafetyOperation =
  /** Access to a file, by "/"-separated path relative to the workspace. */
  | { readonly kind: 'file_access'; readonly access: 'read' | 'write' | 'delete'; readonly path: string }
  /** A Claude Code invocation with its full argument list. */
  | { readonly kind: 'claude_invocation'; readonly role: ClaudeRole; readonly args: readonly string[] }
  /** An external process started without a shell. */
  | { readonly kind: 'process'; readonly executable: string; readonly args: readonly string[] }
  /** Running a generated test file. `screeningReasons` are the test policy's refusals. */
  | { readonly kind: 'test_run'; readonly file: string; readonly enabled: boolean; readonly screeningReasons: readonly string[] }
  /** Installing packages. */
  | { readonly kind: 'package_install'; readonly manager: string }
  /** A network connection made by the factory or something it starts. */
  | { readonly kind: 'network'; readonly host: string };
