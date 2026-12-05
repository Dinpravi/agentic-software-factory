import type { PlannerPort } from '../../factory/planner/port.js';
import { checkClaudeArgs } from '../../safety/claude.js';
import type { ClaudeCodeSettings, PlanDraft } from '../../types/index.js';
import type { ProcessOutcome, ProcessRunnerPort } from '../process.js';
import { PLANNING_SYSTEM_PROMPT, buildPlanDraftSchema, buildPlanningPrompt } from './prompt.js';
import {
  excerpt,
  interpretPlanningOutcome,
  interpretVersionOutcome,
  type ClaudeFailure,
  type ClaudeFailureKind,
  type InterpretContext,
} from './response.js';

export const CLAUDE_CODE_PROVIDER_NAME = 'claude-code';
/** A plan is a few kilobytes; anything near this is runaway output. */
export const DEFAULT_MAX_OUTPUT_BYTES = 5 * 1024 * 1024;
const VERSION_TIMEOUT_MS = 15_000;
const VERSION_MAX_OUTPUT_BYTES = 64 * 1024;

/**
 * What happened during a Claude Code call, for troubleshooting. Never
 * contains the prompt, the ticket, environment values or credentials; output
 * excerpts are redacted.
 */
export interface ClaudeDiagnostics {
  readonly stage: 'availability' | 'planning' | 'execution';
  readonly result: 'ok' | ClaudeFailureKind;
  readonly cliVersion?: string;
  readonly exitCode?: number | null;
  readonly signal?: string | null;
  readonly durationMs?: number;
  readonly stdoutBytes?: number;
  readonly stderrExcerpt?: string;
  readonly subtype?: string;
  readonly costUsd?: number;
  readonly numTurns?: number;
}

export interface ClaudeCodePlannerOptions {
  readonly settings: ClaudeCodeSettings;
  readonly runner: ProcessRunnerPort;
  /** Working directory for the CLI. Use a neutral directory, not the project. */
  readonly cwd: string;
  /** Environment for the CLI (it needs HOME/PATH to find the user's login). Never logged. */
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly maxOutputBytes?: number;
  readonly onDiagnostics?: (diagnostics: ClaudeDiagnostics) => void;
}

/**
 * Command-line arguments for a planning call. Fixed flags plus validated
 * settings; ticket content never appears here (it is sent on stdin).
 *
 * - `-p --output-format json`: non-interactive, one JSON result.
 * - `--json-schema`: ask for structured output matching a PlanDraft.
 * - `--tools ""`: no built-in tools at all (no Bash, no file edits, no web).
 * - `--strict-mcp-config` without `--mcp-config`: no MCP servers.
 * - `--permission-mode dontAsk --permission-prompts none`: anything that
 *   would need permission is denied, and nothing waits for input.
 * - `--disable-slash-commands`, `--no-session-persistence`: no skills, no
 *   saved transcript.
 */
export function buildClaudeArgs(settings: ClaudeCodeSettings, schema: unknown): string[] {
  return [
    '-p',
    '--output-format',
    'json',
    '--json-schema',
    JSON.stringify(schema),
    '--system-prompt',
    PLANNING_SYSTEM_PROMPT,
    '--tools',
    '',
    '--strict-mcp-config',
    '--permission-mode',
    'dontAsk',
    '--permission-prompts',
    'none',
    '--disable-slash-commands',
    '--no-session-persistence',
    ...(settings.model !== undefined ? ['--model', settings.model] : []),
    ...(settings.maxBudgetUsd !== undefined ? ['--max-budget-usd', String(settings.maxBudgetUsd)] : []),
  ];
}

/**
 * Checks Claude Code arguments against the central permission policy
 * (src/safety/claude.ts) right before the CLI is started. Returns a failure
 * when they break it, so a coding mistake can never widen permissions.
 */
export function refuseUnsafeArgs(role: 'version' | 'planning' | 'execution', args: readonly string[]): ClaudeFailure | undefined {
  const decision = checkClaudeArgs(role, args);
  if (decision.decision === 'allowed') return undefined;
  return { kind: 'process_error', message: `Refusing to start Claude Code (${decision.policyId}): ${decision.reason}`, retryable: false };
}

/** Shared by the planner and the executor: runs `claude --version` once and reports it. */
export async function checkClaudeAvailability(options: {
  readonly settings: ClaudeCodeSettings;
  readonly runner: ProcessRunnerPort;
  readonly cwd: string;
  readonly env: InterpretContext['env'];
  readonly ctx: InterpretContext;
  readonly report: (d: ClaudeDiagnostics) => void;
  readonly signal?: AbortSignal;
}): Promise<{ ok: true; version: string } | { ok: false; error: ClaudeFailure }> {
  const { settings, runner, cwd, env, ctx, signal } = options;
  const args = ['--version'];
  const policy = refuseUnsafeArgs('version', args);
  if (policy !== undefined) return { ok: false, error: policy };
  const outcome = await runner.run({
    command: settings.executable,
    args,
    cwd,
    env,
    timeoutMs: Math.min(VERSION_TIMEOUT_MS, settings.timeoutMs),
    maxOutputBytes: VERSION_MAX_OUTPUT_BYTES,
    ...(signal ? { signal } : {}),
  });
  const version = interpretVersionOutcome(outcome, ctx);
  options.report({ stage: 'availability', result: version.ok ? 'ok' : version.error.kind, ...outcomeDiagnostics(outcome, env), ...(version.ok ? { cliVersion: version.version } : {}) });
  return version;
}

export function outcomeDiagnostics(outcome: ProcessOutcome, env: InterpretContext['env']): Partial<ClaudeDiagnostics> {
  if (outcome.kind === 'not_found' || outcome.kind === 'spawn_error') return {};
  const stderr = excerpt(outcome.stderr, env);
  return {
    durationMs: outcome.durationMs,
    stdoutBytes: Buffer.byteLength(outcome.stdout),
    ...(stderr !== '' ? { stderrExcerpt: stderr } : {}),
    ...(outcome.kind === 'exited' ? { exitCode: outcome.exitCode, signal: outcome.signal } : {}),
  };
}

/**
 * A PlannerPort backed by the locally installed Claude Code CLI.
 *
 * It checks once that the executable works (`claude --version`), then runs
 * one non-interactive call per plan with no tools and returns Claude's
 * structured output as the draft. It does not validate the draft itself: the
 * planner service validates every provider's output against the ticket.
 */
export function createClaudeCodePlanner(options: ClaudeCodePlannerOptions): PlannerPort {
  const { settings, runner, cwd, env } = options;
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const ctx: InterpretContext = { executable: settings.executable, timeoutMs: settings.timeoutMs, maxOutputBytes, env };
  const report = (d: ClaudeDiagnostics) => options.onDiagnostics?.(d);
  let cliVersion: string | undefined;

  const fail = (error: ClaudeFailure) => ({ ok: false as const, error: { message: error.message, retryable: error.retryable } });

  return {
    name: CLAUDE_CODE_PROVIDER_NAME,
    method: 'model',
    async plan(request) {
      const { signal } = request;
      if (signal?.aborted) {
        return fail({ kind: 'cancelled', message: 'Planning was cancelled before Claude Code started.', retryable: false });
      }

      if (cliVersion === undefined) {
        const version = await checkClaudeAvailability({ settings, runner, cwd, env, ctx, report, ...(signal ? { signal } : {}) });
        if (!version.ok) return fail(version.error);
        cliVersion = version.version;
      }

      const args = buildClaudeArgs(settings, buildPlanDraftSchema(request.ticket, request.platformAreas));
      const refused = refuseUnsafeArgs('planning', args);
      if (refused !== undefined) return fail(refused);
      const outcome = await runner.run({
        command: settings.executable,
        args,
        stdin: buildPlanningPrompt(request.ticket, request.platformAreas),
        cwd,
        env,
        timeoutMs: settings.timeoutMs,
        maxOutputBytes,
        ...(signal ? { signal } : {}),
      });
      const interpreted = interpretPlanningOutcome(outcome, ctx);
      const envelope = interpreted.ok ? interpreted.envelope : undefined;
      report({
        stage: 'planning',
        result: interpreted.ok ? 'ok' : interpreted.error.kind,
        cliVersion,
        ...outcomeDiagnostics(outcome, env),
        ...(envelope?.subtype !== undefined ? { subtype: envelope.subtype } : {}),
        ...(envelope?.costUsd !== undefined ? { costUsd: envelope.costUsd } : {}),
        ...(envelope?.numTurns !== undefined ? { numTurns: envelope.numTurns } : {}),
      });
      if (!interpreted.ok) return fail(interpreted.error);
      // Unvalidated on purpose: planTicket validates it against the ticket.
      return { ok: true, value: interpreted.draft as PlanDraft };
    },
  };
}
