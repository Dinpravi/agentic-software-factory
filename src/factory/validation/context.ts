import type { ClockPort } from '../../adapters/clock.js';
import { defaultSafetyEngine, type SafetyEngine } from '../../safety/engine.js';
import { redactSecrets } from '../../safety/redact.js';
import type { ValidationCheck } from '../../types/index.js';
import type { WorkspaceDeps } from '../execution/workspace.js';
import { decodeText } from './files.js';
import type { SyntaxCheckerPort, TestRunnerPort, WorkspaceReaderPort } from './port.js';

export interface ValidationDeps extends WorkspaceDeps {
  readonly reader: WorkspaceReaderPort;
  readonly syntax: SyntaxCheckerPort;
  readonly tests: TestRunnerPort;
  readonly clock: ClockPort;
  readonly generateId: () => string;
  /** The Safety Engine; defaults to the central policy. Decides file reads and test runs. */
  readonly safety?: SafetyEngine;
}

export interface ValidateOptions {
  /** Explicit opt-in to run test code that passes the test policy. Default: false. */
  readonly runTests?: boolean;
  /** Time limit per test file. */
  readonly testTimeoutMs: number;
  readonly signal?: AbortSignal;
}

/** Limits that keep validation bounded on large or hostile workspaces. */
export const VALIDATION_LIMITS = {
  maxInspectedFiles: 2000,
  maxFileBytes: 5 * 1024 * 1024,
  maxScreenedFiles: 2000,
  maxProcessSyntaxChecks: 500,
  maxTestFiles: 50,
  maxTestOutputBytes: 1024 * 1024,
  maxExcerptChars: 1500,
} as const;

/** Records one check in the validation result. */
export type AddCheck = (check: ValidationCheck) => void;

/** Thrown inside the validation steps when the caller's signal aborts. */
export class Cancelled extends Error {}

/** The Safety Engine the validation uses: the injected one or the central default. */
export function safetyOf(deps: ValidationDeps): SafetyEngine {
  return deps.safety ?? defaultSafetyEngine;
}

/** The tail of process output, redacted and capped for results. */
export function excerpt(text: string): string {
  const clean = redactSecrets(text).trim();
  const max = VALIDATION_LIMITS.maxExcerptChars;
  return clean.length <= max ? clean : `…${clean.slice(clean.length - max + 1)}`;
}

/** An error's message, redacted and capped. */
export function errorText(error: unknown): string {
  return redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 500);
}

/** A workspace file as UTF-8 text, or null when the policy refuses it or it cannot be read or decoded. */
export function readText(rel: string, root: string, deps: ValidationDeps): string | null {
  if (safetyOf(deps).evaluate({ kind: 'file_access', access: 'read', path: rel }).decision !== 'allowed') return null;
  const read = deps.reader.read(root, rel, VALIDATION_LIMITS.maxFileBytes);
  return read.ok ? decodeText(read.value.bytes) : null;
}
