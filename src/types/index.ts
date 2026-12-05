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
