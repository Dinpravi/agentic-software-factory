import type { ProcessOutcome } from '../process.js';
import { excerpt, interpretPlanningOutcome, type ClaudeFailure, type ClaudeResultEnvelope, type InterpretContext } from './response.js';

export interface PermissionDenial {
  readonly tool: string;
  /** The file path or pattern the tool was denied for, when present. */
  readonly target?: string;
}

/**
 * Tool calls Claude Code refused (the envelope's `permission_denials`), e.g.
 * an attempt to write outside the workspace. Read defensively.
 */
export function parsePermissionDenials(stdout: string): PermissionDenial[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    return [];
  }
  const envelope = Array.isArray(parsed) ? parsed.at(-1) : parsed;
  const denials = typeof envelope === 'object' && envelope !== null ? (envelope as Record<string, unknown>).permission_denials : undefined;
  if (!Array.isArray(denials)) return [];
  return denials.flatMap((d: unknown) => {
    if (typeof d !== 'object' || d === null) return [];
    const record = d as Record<string, unknown>;
    if (typeof record.tool_name !== 'string') return [];
    const input = typeof record.tool_input === 'object' && record.tool_input !== null ? (record.tool_input as Record<string, unknown>) : {};
    const target = [input.file_path, input.path, input.pattern].find((v): v is string => typeof v === 'string');
    return [{ tool: record.tool_name, ...(target !== undefined ? { target } : {}) }];
  });
}

/** Execution wording for the shared Claude Code outcome interpreter. */
export function executionContext(ctx: InterpretContext): InterpretContext {
  return { ...ctx, activity: 'Execution', outputLabel: 'structured execution report', timeoutSetting: 'FACTORY_CLAUDE_EXECUTION_TIMEOUT_MS' };
}

/**
 * Turns the outcome of an execution call into the provider's (untrusted)
 * report plus notes, or a classified failure. Failure handling is shared
 * with the planner: missing executable, authentication, timeout,
 * cancellation, non-zero exit, API errors and invalid output.
 */
export function interpretExecutionOutcome(
  outcome: ProcessOutcome,
  ctx: InterpretContext,
): { ok: true; report: unknown; notes: string[]; envelope: ClaudeResultEnvelope } | { ok: false; error: ClaudeFailure } {
  const interpreted = interpretPlanningOutcome(outcome, executionContext(ctx));
  if (!interpreted.ok) return interpreted;
  const stdout = outcome.kind === 'exited' ? outcome.stdout : '';
  const denials = parsePermissionDenials(stdout);
  const notes = denials.length > 0
    ? [
        `Claude Code refused ${denials.length} tool call(s) outside its permissions: ${denials
          .slice(0, 10)
          .map((d) => (d.target !== undefined ? `${d.tool} ${excerpt(d.target, ctx.env)}` : d.tool))
          .join('; ')}.`,
      ]
    : [];
  return { ok: true, report: interpreted.draft, notes, envelope: interpreted.envelope };
}
