import type { ExecutionPort } from '../../factory/execution/port.js';
import type { ClaudeCodeSettings, ExecutionReport, ExecutionUsage } from '../../types/index.js';
import type { ProcessRunnerPort } from '../process.js';
import { EXECUTION_SYSTEM_PROMPT, EXECUTION_TOOLS, buildExecutionPrompt, buildExecutionReportSchema } from './execution-prompt.js';
import { executionContext, interpretExecutionOutcome } from './execution-response.js';
import {
  CLAUDE_CODE_PROVIDER_NAME,
  DEFAULT_MAX_OUTPUT_BYTES,
  checkClaudeAvailability,
  outcomeDiagnostics,
  refuseUnsafeArgs,
  type ClaudeDiagnostics,
} from './provider.js';
import type { ClaudeFailure, ClaudeResultEnvelope, InterpretContext } from './response.js';

/** The usage Claude Code reported in its result envelope; undefined when it reported none. */
export function usageFrom(envelope: ClaudeResultEnvelope): ExecutionUsage | undefined {
  const fields = {
    costUsd: envelope.costUsd,
    inputTokens: envelope.inputTokens,
    outputTokens: envelope.outputTokens,
    cacheReadInputTokens: envelope.cacheReadInputTokens,
    cacheCreationInputTokens: envelope.cacheCreationInputTokens,
    numTurns: envelope.numTurns,
  };
  const present = Object.entries(fields).filter(([, v]) => v !== undefined);
  return present.length === 0 ? undefined : { source: 'provider_reported', ...Object.fromEntries(present) };
}

export interface ClaudeCodeExecutorOptions {
  readonly settings: ClaudeCodeSettings;
  readonly runner: ProcessRunnerPort;
  /** Environment for the CLI (it needs HOME/PATH to find the user's login). Never logged. */
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly maxOutputBytes?: number;
  readonly onDiagnostics?: (diagnostics: ClaudeDiagnostics) => void;
}

/**
 * Command-line arguments for an execution call. Fixed flags plus validated
 * settings; ticket and plan content never appear here (they go on stdin).
 *
 * Unlike planning, execution needs to edit files, so it gets exactly the
 * file tools and nothing else:
 * - `--tools Read,Write,Edit,Glob,Grep`: no Bash, no web, no agents.
 * - `--permission-mode acceptEdits`: file edits inside the working
 *   directory (the workspace) are approved without asking.
 * - `--permission-prompts none`: anything else that would need approval
 *   (paths outside the workspace) is denied automatically.
 * - `--restricted`: confines the file tools to the working directory,
 *   refuses bypassPermissions, ignores user/project/local settings files
 *   (so a workspace cannot grant itself permissions or hooks), and protects
 *   settings and git files.
 * - `--strict-mcp-config` with no `--mcp-config`: no MCP servers.
 * - No `--add-dir`: Claude sees no directory besides the workspace.
 * - `--append-system-prompt`: keeps Claude Code's own tool instructions and
 *   adds the execution rules.
 */
export function buildExecutorArgs(settings: ClaudeCodeSettings, schema: unknown): string[] {
  return [
    '-p',
    '--output-format',
    'json',
    '--json-schema',
    JSON.stringify(schema),
    '--append-system-prompt',
    EXECUTION_SYSTEM_PROMPT,
    '--tools',
    EXECUTION_TOOLS.join(','),
    '--permission-mode',
    'acceptEdits',
    '--permission-prompts',
    'none',
    '--restricted',
    '--strict-mcp-config',
    '--disable-slash-commands',
    '--no-session-persistence',
    ...(settings.model !== undefined ? ['--model', settings.model] : []),
    ...(settings.maxBudgetUsd !== undefined ? ['--max-budget-usd', String(settings.maxBudgetUsd)] : []),
  ];
}

/**
 * An ExecutionPort backed by the local Claude Code CLI. It runs Claude Code
 * in the (already validated, canonical) workspace with file tools only, and
 * returns its structured completion report. The execution service validates
 * that report and reconciles it with the changes it observes itself.
 */
export function createClaudeCodeExecutor(options: ClaudeCodeExecutorOptions): ExecutionPort {
  const { settings, runner, env } = options;
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const ctx: InterpretContext = executionContext({ executable: settings.executable, timeoutMs: settings.timeoutMs, maxOutputBytes, env });
  const report = (d: ClaudeDiagnostics) => options.onDiagnostics?.(d);
  let cliVersion: string | undefined;

  const fail = (error: ClaudeFailure) => ({ ok: false as const, error: { kind: error.kind, message: error.message, retryable: error.retryable } });

  return {
    name: CLAUDE_CODE_PROVIDER_NAME,
    async execute(request) {
      const { signal, workspaceDir } = request;
      if (signal?.aborted) {
        return fail({ kind: 'cancelled', message: 'Execution was cancelled before Claude Code started.', retryable: false });
      }
      if (cliVersion === undefined) {
        const version = await checkClaudeAvailability({ settings, runner, cwd: workspaceDir, env, ctx, report, ...(signal ? { signal } : {}) });
        if (!version.ok) return fail(version.error);
        cliVersion = version.version;
      }

      const args = buildExecutorArgs(settings, buildExecutionReportSchema(request.plan));
      const refused = refuseUnsafeArgs('execution', args);
      if (refused !== undefined) return fail(refused);
      const outcome = await runner.run({
        command: settings.executable,
        args,
        stdin: buildExecutionPrompt(request.ticket, request.plan, workspaceDir),
        cwd: workspaceDir,
        env,
        timeoutMs: settings.timeoutMs,
        maxOutputBytes,
        ...(signal ? { signal } : {}),
      });
      const interpreted = interpretExecutionOutcome(outcome, ctx);
      const envelope = interpreted.ok ? interpreted.envelope : undefined;
      report({
        stage: 'execution',
        result: interpreted.ok ? 'ok' : interpreted.error.kind,
        cliVersion,
        ...outcomeDiagnostics(outcome, env),
        ...(envelope?.subtype !== undefined ? { subtype: envelope.subtype } : {}),
        ...(envelope?.costUsd !== undefined ? { costUsd: envelope.costUsd } : {}),
        ...(envelope?.numTurns !== undefined ? { numTurns: envelope.numTurns } : {}),
      });
      if (!interpreted.ok) return fail(interpreted.error);
      const usage = usageFrom(interpreted.envelope);
      // Unvalidated on purpose: executePlan validates and reconciles it.
      return { ok: true, value: { report: interpreted.report as ExecutionReport, notes: interpreted.notes, ...(usage ? { usage } : {}) } };
    },
  };
}
