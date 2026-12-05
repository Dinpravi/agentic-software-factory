import { redactSecrets } from '../../safety/redact.js';
import type { ProcessOutcome } from '../process.js';

/**
 * Why a Claude Code call failed.
 * - unavailable: the executable is missing or cannot be run.
 * - auth: Claude Code is not logged in, or its credentials were rejected.
 * - timeout: the call took longer than the configured timeout.
 * - cancelled: the caller aborted the call.
 * - nonzero_exit: the CLI exited with an error and no more specific cause.
 * - api_error: the CLI ran but reported an error (rate limit, overload, budget).
 * - invalid_output: empty, malformed, oversized, or missing the structured plan.
 * - process_error: anything else about running the process.
 */
export type ClaudeFailureKind =
  | 'unavailable'
  | 'auth'
  | 'timeout'
  | 'cancelled'
  | 'nonzero_exit'
  | 'api_error'
  | 'invalid_output'
  | 'process_error';

export interface ClaudeFailure {
  readonly kind: ClaudeFailureKind;
  readonly message: string;
  readonly retryable: boolean;
}

/** Fields of the `--output-format json` result envelope that the factory reads. */
export interface ClaudeResultEnvelope {
  readonly type: 'result';
  readonly subtype: string | undefined;
  readonly isError: boolean;
  readonly result: string | undefined;
  readonly structuredOutput: unknown;
  readonly apiErrorStatus: number | undefined;
  readonly costUsd: number | undefined;
  readonly numTurns: number | undefined;
  /** Token counts from the envelope's `usage` object, when present. */
  readonly inputTokens: number | undefined;
  readonly outputTokens: number | undefined;
  readonly cacheReadInputTokens: number | undefined;
  readonly cacheCreationInputTokens: number | undefined;
}

/** Context for turning raw process output into safe messages. */
export interface InterpretContext {
  readonly executable: string;
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
  /** Used only to redact secret values from excerpts. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Wording for messages; defaults describe planning. */
  readonly activity?: string;
  readonly outputLabel?: string;
  readonly timeoutSetting?: string;
}

const AUTH_FAILURE =
  /not logged in|please run \/login|\/login\b|invalid api key|invalid x-api-key|authentication[_ ](?:error|failed)|unauthori[sz]ed|oauth token (?:has )?(?:expired|revoked)|credentials? (?:are |is )?(?:missing|invalid|expired)/i;
const TRANSIENT_FAILURE = /overloaded|rate[ _-]?limit|too many requests|temporarily unavailable|ECONNRESET|ETIMEDOUT|socket hang up/i;
const MAX_EXCERPT = 500;

/** A short, single-line, secret-free excerpt of process output for error messages. */
export function excerpt(text: string, env: InterpretContext['env']): string {
  const clean = redactSecrets(text, env).replace(/\s+/g, ' ').trim();
  return clean.length <= MAX_EXCERPT ? clean : `${clean.slice(0, MAX_EXCERPT - 1)}…`;
}

function failure(kind: ClaudeFailureKind, message: string, retryable: boolean): { ok: false; error: ClaudeFailure } {
  return { ok: false, error: { kind, message, retryable } };
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function toEnvelope(value: unknown): ClaudeResultEnvelope | undefined {
  // Accept a single result object, or an array of messages ending with one.
  const candidate = Array.isArray(value) ? [...value].reverse().find((m) => asObject(m)?.type === 'result') : value;
  const obj = asObject(candidate);
  if (obj?.type !== 'result') return undefined;
  const usage = asObject(obj.usage);
  const count = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined);
  return {
    type: 'result',
    subtype: typeof obj.subtype === 'string' ? obj.subtype : undefined,
    isError: obj.is_error === true,
    result: typeof obj.result === 'string' ? obj.result : undefined,
    structuredOutput: obj.structured_output,
    apiErrorStatus: typeof obj.api_error_status === 'number' ? obj.api_error_status : undefined,
    costUsd: typeof obj.total_cost_usd === 'number' ? obj.total_cost_usd : undefined,
    numTurns: typeof obj.num_turns === 'number' ? obj.num_turns : undefined,
    inputTokens: count(usage?.input_tokens),
    outputTokens: count(usage?.output_tokens),
    cacheReadInputTokens: count(usage?.cache_read_input_tokens),
    cacheCreationInputTokens: count(usage?.cache_creation_input_tokens),
  };
}

/**
 * Finds the result envelope in stdout. Tolerates text before the JSON (for
 * example a warning line) by falling back to the last line that parses.
 */
export function parseEnvelope(stdout: string): ClaudeResultEnvelope | undefined {
  const trimmed = stdout.trim();
  if (trimmed === '') return undefined;
  try {
    return toEnvelope(JSON.parse(trimmed));
  } catch {
    const lines = trimmed.split(/\r?\n/).filter((l) => l.trim() !== '');
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const envelope = toEnvelope(JSON.parse(lines[i] ?? ''));
        if (envelope) return envelope;
      } catch {
        // keep looking
      }
    }
    return undefined;
  }
}

/** The plan object: `structured_output`, or a JSON object in the `result` text (optionally fenced). */
function extractDraft(envelope: ClaudeResultEnvelope): unknown {
  if (asObject(envelope.structuredOutput)) return envelope.structuredOutput;
  if (envelope.result === undefined) return undefined;
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(envelope.result.trim());
  try {
    const parsed: unknown = JSON.parse(fenced?.[1] ?? envelope.result);
    return asObject(parsed);
  } catch {
    return undefined;
  }
}

function envelopeFailure(envelope: ClaudeResultEnvelope, ctx: InterpretContext): { ok: false; error: ClaudeFailure } {
  const detail = excerpt(envelope.result ?? envelope.subtype ?? 'no details given', ctx.env);
  const status = envelope.apiErrorStatus;
  if (status === 401 || status === 403 || AUTH_FAILURE.test(envelope.result ?? '')) {
    return failure('auth', `Claude Code could not authenticate: ${detail}. Log in with \`claude\` (or \`claude auth\`) and try again.`, false);
  }
  if (envelope.subtype === 'error_max_budget_usd') {
    return failure('api_error', 'Claude Code stopped because the spending cap (FACTORY_CLAUDE_MAX_BUDGET_USD) was reached.', false);
  }
  const transient = status === 429 || (status !== undefined && status >= 500) || TRANSIENT_FAILURE.test(envelope.result ?? '');
  return failure('api_error', `Claude Code reported an error (${envelope.subtype ?? 'error'}${status !== undefined ? `, HTTP ${status}` : ''}): ${detail}`, transient);
}

/**
 * Turns the outcome of running `claude -p --output-format json ...` into the
 * plan object or a classified failure. Never throws.
 */
export function interpretPlanningOutcome(
  outcome: ProcessOutcome,
  ctx: InterpretContext,
): { ok: true; draft: unknown; envelope: ClaudeResultEnvelope } | { ok: false; error: ClaudeFailure } {
  switch (outcome.kind) {
    case 'not_found':
      return failure('unavailable', `Claude Code executable "${ctx.executable}" was not found. Install Claude Code or set FACTORY_CLAUDE_EXECUTABLE.`, false);
    case 'spawn_error':
      return outcome.code === 'EACCES'
        ? failure('unavailable', `Claude Code executable "${ctx.executable}" is not executable (EACCES).`, false)
        : failure('process_error', `Claude Code could not be started${outcome.code ? ` (${outcome.code})` : ''}: ${excerpt(outcome.message, ctx.env)}`, false);
    case 'timeout':
      return failure('timeout', `Claude Code did not finish within ${Math.round(ctx.timeoutMs / 1000)} s and was stopped. Raise ${ctx.timeoutSetting ?? 'FACTORY_CLAUDE_TIMEOUT_MS'} for large tickets.`, true);
    case 'aborted':
      return failure('cancelled', `${ctx.activity ?? 'Planning'} was cancelled; Claude Code was stopped.`, false);
    case 'output_limit':
      return failure('invalid_output', `Claude Code produced more than ${ctx.maxOutputBytes} bytes of output and was stopped.`, false);
    case 'exited':
      break;
  }

  if (outcome.signal !== null) {
    return failure('process_error', `Claude Code was terminated by signal ${outcome.signal}.`, true);
  }
  const envelope = parseEnvelope(outcome.stdout);
  if (envelope?.isError === true || (envelope !== undefined && envelope.subtype !== undefined && envelope.subtype !== 'success')) {
    return envelopeFailure(envelope, ctx);
  }
  if (outcome.exitCode !== 0) {
    const output = `${outcome.stderr}\n${envelope ? '' : outcome.stdout}`;
    if (AUTH_FAILURE.test(output)) {
      return failure('auth', `Claude Code could not authenticate: ${excerpt(output, ctx.env)}. Log in with \`claude\` (or \`claude auth\`) and try again.`, false);
    }
    const detail = excerpt(output, ctx.env);
    return failure('nonzero_exit', `Claude Code exited with code ${outcome.exitCode}${detail !== '' ? `: ${detail}` : ''}`, TRANSIENT_FAILURE.test(output));
  }
  if (outcome.stdout.trim() === '') {
    return failure('invalid_output', 'Claude Code returned empty output.', true);
  }
  if (envelope === undefined) {
    return failure('invalid_output', `Claude Code returned output that is not a JSON result: ${excerpt(outcome.stdout, ctx.env).slice(0, 120)}`, true);
  }
  const draft = extractDraft(envelope);
  if (draft === undefined) {
    return failure('invalid_output', `Claude Code returned no ${ctx.outputLabel ?? 'structured plan'} (missing or malformed JSON).`, true);
  }
  return { ok: true, draft, envelope };
}

/** Interprets `claude --version`. */
export function interpretVersionOutcome(
  outcome: ProcessOutcome,
  ctx: InterpretContext,
): { ok: true; version: string } | { ok: false; error: ClaudeFailure } {
  if (outcome.kind === 'exited' && outcome.exitCode === 0) {
    const version = /\d+\.\d+\.\d+\S*/.exec(outcome.stdout)?.[0];
    if (version !== undefined) return { ok: true, version };
    return failure('unavailable', `"${ctx.executable} --version" did not print a version; is it Claude Code?`, false);
  }
  if (outcome.kind === 'exited' || outcome.kind === 'output_limit') {
    const detail = outcome.kind === 'exited' ? excerpt(`${outcome.stderr} ${outcome.stdout}`, ctx.env) : '';
    return failure('unavailable', `"${ctx.executable} --version" failed${outcome.kind === 'exited' ? ` with code ${outcome.exitCode}` : ''}${detail ? `: ${detail}` : ''}`, false);
  }
  if (outcome.kind === 'timeout') {
    return failure('unavailable', `"${ctx.executable} --version" did not respond in time.`, true);
  }
  // not_found, spawn_error and aborted map exactly as for planning.
  return interpretPlanningOutcome(outcome, ctx) as { ok: false; error: ClaudeFailure };
}
