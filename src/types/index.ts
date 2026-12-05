/**
 * Shared type definitions for the Software Factory.
 * This module holds types only: no runtime code, no imports with side effects.
 */

export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

/** Fully resolved, validated factory configuration. All paths are absolute. */
export interface FactoryConfig {
  /** Root of the factory project (where package.json lives). */
  readonly rootDir: string;
  /** Factory source code. Generated work must never be written here. */
  readonly sourceDir: string;
  /** Isolated directory where target projects are checked out and modified. */
  readonly workspaceDir: string;
  /** Directory holding incoming ticket definitions. */
  readonly ticketsDir: string;
  /** Directory where run logs and artifacts are recorded. */
  readonly runsDir: string;
  readonly logLevel: LogLevel;
}

export const PLANNER_PROVIDERS = ['rule-based', 'claude'] as const;
export type PlannerProviderName = (typeof PLANNER_PROVIDERS)[number];

/** How the Claude Code planner provider runs the local `claude` CLI. */
export interface ClaudeCodeSettings {
  /** Executable name (looked up on PATH) or absolute path. */
  readonly executable: string;
  readonly timeoutMs: number;
  /** Model alias or name passed to `--model`; the CLI default when unset. */
  readonly model?: string;
  /** Spending cap passed to `--max-budget-usd`; none when unset. */
  readonly maxBudgetUsd?: number;
}

/** Planner selection. Separate from FactoryConfig: only `factory plan` needs it. */
export interface PlannerConfig {
  /** Provider used when `--provider` is not given. */
  readonly provider: PlannerProviderName;
  readonly claude: ClaudeCodeSettings;
}

/** Settings for `factory execute`. The workspace itself is FactoryConfig.workspaceDir. */
export interface ExecutionConfig {
  readonly claude: ClaudeCodeSettings;
}

export interface ConfigIssue {
  readonly key: string;
  readonly message: string;
}

export type ConfigResult =
  | { readonly ok: true; readonly config: FactoryConfig }
  | { readonly ok: false; readonly issues: readonly ConfigIssue[] };

export type CheckStatus = 'pass' | 'fail';

export interface CheckResult {
  readonly name: string;
  readonly status: CheckStatus;
  readonly message: string;
}

export interface HealthReport {
  readonly healthy: boolean;
  readonly checks: readonly CheckResult[];
}

/** Generic success-or-failure result for expected failures. */
export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export * from './ticket.js';
export * from './plan.js';
export * from './execution.js';
export * from './validation.js';
export * from './safety.js';
export * from './report.js';
