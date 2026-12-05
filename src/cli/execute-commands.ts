import path from 'node:path';
import { createClaudeCodeExecutor } from '../adapters/claude-code/executor.js';
import { createClaudeCodePlanner, type ClaudeDiagnostics } from '../adapters/claude-code/provider.js';
import type { FileSystemPort } from '../adapters/filesystem.js';
import type { RandomPort } from '../adapters/random.js';
import type { WorkspaceInspectorPort, WorkspaceSnapshot } from '../adapters/workspace.js';
import type { WorkspaceReaderPort } from '../factory/validation/port.js';
import type { SafetyEngine } from '../safety/engine.js';
import { loadConfig, loadExecutionConfig, loadPlannerConfig, type Env } from '../factory/config.js';
import {
  WORKSPACE_SNAPSHOT_OPTIONS,
  buildExecutionRecord,
  createExecutionIdGenerator,
  describeExecutionError,
  executePlan,
} from '../factory/execution/index.js';
import { createRuleBasedPlanner, describePlannerError, planTicket, type PlannerPort } from '../factory/planner/index.js';
import { FileTicketRepository, formatValidationIssues } from '../factory/tickets/index.js';
import { RunsRepository } from '../factory/runs/repository.js';
import { PLANNER_PROVIDERS, type ExecutionResult, type ExecutionStatus, type ImplementationPlan, type PlannerProviderName } from '../types/index.js';
import { EXIT_CANCELLED, formatDiagnostics, formatPlan, type PlanCliDeps } from './plan-commands.js';

export interface ExecutionCliDeps {
  readonly inspector: WorkspaceInspectorPort;
  readonly fs: FileSystemPort;
  readonly random: RandomPort;
  /** Reads workspace files (without following symlinks) to scan them for secrets before execution. */
  readonly reader?: WorkspaceReaderPort;
  /** The Safety Engine; defaults to the central policy. */
  readonly safety?: SafetyEngine;
}

export interface ExecuteCommandContext {
  readonly rootDir: string;
  readonly env: Env;
  /** Ticket storage, clock, process runner and the planner's neutral working directory. */
  readonly planning: PlanCliDeps;
  readonly execution: ExecutionCliDeps;
  /** Aborted on Ctrl+C; stops a running Claude Code process. */
  readonly signal?: AbortSignal;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
}

/** Execution providers. Only Claude Code exists today, and it must be chosen explicitly. */
export const EXECUTION_PROVIDERS = ['claude'] as const;

export const EXECUTE_USAGE = `Usage:
  factory execute <ticket-id> --provider claude [--planner rule-based|claude] [--accept-review] [--json]

  --provider       Execution provider (required; only "claude" is available)
  --planner        Planning provider (default: FACTORY_PLANNER_PROVIDER, else rule-based)
  --accept-review  Execute even though the safety assessment needs review: you have
                   reviewed its findings (see "factory safety <ticket-id>").
                   Never overrides a "blocked" assessment.
  --json           Print the execution result as JSON

Plans the ticket, checks the ticket and plan against the safety policy, then
lets Claude Code implement the plan inside the configured workspace
(FACTORY_WORKSPACE_DIR) with file tools only. The result is saved to the runs
directory. A "completed" result is not validation.`;

/** Exit codes for `factory execute`, one per final status. Usage errors exit 2. */
export const EXECUTE_EXIT_CODES: Readonly<Record<ExecutionStatus, number>> = {
  completed: 0,
  failed: 1,
  needs_clarification: 3,
  blocked: 4,
  partially_completed: 5,
  cancelled: EXIT_CANCELLED,
};

export function formatExecutionResult(result: ExecutionResult): string {
  const lines = [
    `Execution ${result.executionId} for ${result.ticketId}  [${result.status}]`,
    `Provider: ${result.provider} (plan by ${result.planGeneratedBy})`,
    `Workspace: ${result.workspace}`,
    `Started: ${result.startedAt}  Finished: ${result.completedAt}`,
  ];
  if (result.safety !== undefined) {
    lines.push(`Safety: ${result.safety.decision}${result.safety.reviewAccepted ? ' (review accepted with --accept-review)' : ''}; ${result.safety.summary}`);
  }
  if (result.summary !== undefined) lines.push(`Summary (reported by the provider): ${result.summary}`);
  const section = (title: string, items: readonly string[]) => {
    if (items.length === 0) return;
    lines.push(`${title}:`, ...items.map((i) => `  ${i}`));
  };
  section('Completed steps', result.completedSteps);
  section('Failed steps', result.failedSteps);
  section('Blocked steps', result.blockedSteps);
  section('Unfinished steps', result.unfinishedSteps);
  section('Files created (observed)', result.files.created);
  section('Files modified (observed)', result.files.modified);
  section('Files deleted (observed)', result.files.deleted);
  section('Blockers', result.blockers);
  section('Local stand-ins for external systems (reported)', result.standIns ?? []);
  section('Diagnostics', result.diagnostics);
  if (result.error) {
    lines.push(`Error (${result.error.code}${result.error.kind ? `/${result.error.kind}` : ''}${result.error.retryable ? ', retryable' : ''}): ${result.error.message}`);
  }
  lines.push('Independent validation: not performed (execution success is not proof of correctness).');
  return lines.join('\n');
}

interface ParsedArgs {
  readonly ticketId: string;
  readonly planner: PlannerProviderName | undefined;
  readonly json: boolean;
  readonly acceptReview: boolean;
}

function parseArgs(args: readonly string[]): ParsedArgs | string {
  let provider: string | undefined;
  let planner: string | undefined;
  let json = false;
  let acceptReview = false;
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? '';
    if (arg === '--json') json = true;
    else if (arg === '--accept-review') acceptReview = true;
    else if (arg === '--provider' || arg === '--planner') {
      const value = args[++i];
      if (value === undefined) return `${arg} needs a value`;
      if (arg === '--provider') provider = value;
      else planner = value;
    } else if (arg.startsWith('--provider=')) provider = arg.slice('--provider='.length);
    else if (arg.startsWith('--planner=')) planner = arg.slice('--planner='.length);
    else if (arg.startsWith('-')) return `Unknown option: ${arg}`;
    else positional.push(arg);
  }
  if (positional.length !== 1) return 'Expected exactly one ticket ID';
  if (provider === undefined) return 'Choose an execution provider explicitly with --provider claude';
  if (!(EXECUTION_PROVIDERS as readonly string[]).includes(provider)) {
    return `Unknown execution provider "${provider}" (expected ${EXECUTION_PROVIDERS.join(' or ')})`;
  }
  if (planner !== undefined && !(PLANNER_PROVIDERS as readonly string[]).includes(planner)) {
    return `Unknown planner "${planner}" (expected ${PLANNER_PROVIDERS.join(' or ')})`;
  }
  return { ticketId: positional[0] ?? '', planner: planner as PlannerProviderName | undefined, json, acceptReview };
}

/** Results whose workspace was never prepared: there is nothing worth recording about it. */
const UNPREPARED_WORKSPACE = new Set(['workspace_unavailable', 'workspace_permission', 'workspace_unsafe']);

/**
 * Saves the result as runs/<executionId>.json, plus runs/<executionId>.record.json
 * holding the executed plan and a manifest of the workspace right after the
 * run (for `factory validate`). Never overwrites a file and never writes
 * outside the runs directory. Returns warnings for anything not saved.
 */
function saveRun(result: ExecutionResult, plan: ImplementationPlan, runsDir: string, ctx: ExecuteCommandContext): string[] {
  const runs = new RunsRepository(ctx.planning.storage, runsDir);
  const saved = runs.saveExecutionResult(result);
  if (!saved.ok) return [`Could not save the execution result in ${runsDir}: ${saved.error.message}`];
  let after: WorkspaceSnapshot | null = null;
  if (result.status !== 'needs_clarification' && !UNPREPARED_WORKSPACE.has(result.error?.code ?? '')) {
    try {
      const snapshot = ctx.execution.inspector.snapshot(result.workspace, WORKSPACE_SNAPSHOT_OPTIONS);
      after = snapshot.ok ? snapshot.value : null;
    } catch {
      after = null;
    }
  }
  const record = runs.saveExecutionRecord(buildExecutionRecord(result, plan, after));
  return record.ok ? [] : [`Could not save the execution record: ${record.error.message}`];
}

/**
 * Runs `factory execute ...`: load the ticket, plan it, refuse unless the
 * plan is ready, execute it in the workspace, save and print the result.
 */
export async function runExecuteCommand(args: readonly string[], ctx: ExecuteCommandContext): Promise<number> {
  const parsed = parseArgs(args);
  if (typeof parsed === 'string') {
    ctx.stderr(`${parsed}\n\n${EXECUTE_USAGE}`);
    return 2;
  }

  const config = loadConfig(ctx.rootDir, ctx.env);
  const plannerConfig = loadPlannerConfig(ctx.rootDir, ctx.env);
  const executionConfig = loadExecutionConfig(ctx.rootDir, ctx.env);
  if (!config.ok || !plannerConfig.ok || !executionConfig.ok) {
    const issues = [
      ...(config.ok ? [] : config.issues),
      ...(plannerConfig.ok ? [] : plannerConfig.issues),
      ...(executionConfig.ok ? [] : executionConfig.issues),
    ];
    // The same key can be reported by both Claude configs (e.g. the executable).
    const unique = [...new Set(issues.map((i) => `  ${i.key} ${i.message}`))];
    ctx.stderr(`Invalid configuration:\n${unique.join('\n')}`);
    return 1;
  }

  const repository = new FileTicketRepository(ctx.planning.storage, config.config.ticketsDir);
  const found = repository.get(parsed.ticketId);
  if (!found.ok) {
    const details = found.error.issues ? `\n${formatValidationIssues(found.error.issues)}` : '';
    ctx.stderr(`${found.error.message}${details}`);
    return 1;
  }

  const debug = config.config.logLevel === 'debug';
  const onDiagnostics = debug ? { onDiagnostics: (d: ClaudeDiagnostics) => ctx.stderr(formatDiagnostics(d)) } : {};
  const options = ctx.signal ? { signal: ctx.signal } : {};

  // 1. Plan with the existing planner service (nothing is stored).
  const plannerName = parsed.planner ?? plannerConfig.config.provider;
  const planner: PlannerPort =
    plannerName === 'claude'
      ? createClaudeCodePlanner({
          settings: plannerConfig.config.claude,
          runner: ctx.planning.processRunner,
          cwd: ctx.planning.claudeWorkDir,
          env: ctx.env,
          ...onDiagnostics,
        })
      : createRuleBasedPlanner();
  const planned = await planTicket(found.value, { provider: planner, clock: ctx.planning.clock }, options);
  if (ctx.signal?.aborted) {
    ctx.stderr('Cancelled during planning; nothing was executed.');
    return EXIT_CANCELLED;
  }
  if (!planned.ok) {
    ctx.stderr(`${describePlannerError(planned.error)}\nNothing was executed.`);
    return 1;
  }
  const plan = planned.value;

  // 2. A plan that needs clarification is refused by the execution service
  //    itself (before the workspace or Claude Code is touched).
  if (plan.status !== 'ready') {
    ctx.stderr(`The plan for ${plan.ticket.id} needs clarification, so it will not be executed.\n\n${formatPlan(plan)}\n`);
  }

  // 3. Execute in the configured workspace.
  if (!parsed.json && plan.status === 'ready') ctx.stderr(`Checking the safety policy, then executing the plan for ${plan.ticket.id} in ${config.config.workspaceDir} with Claude Code (file tools only)...`);
  const executor = createClaudeCodeExecutor({
    settings: executionConfig.config.claude,
    runner: ctx.planning.processRunner,
    env: ctx.env,
    ...onDiagnostics,
  });
  const executed = await executePlan(
    { ticket: found.value, plan },
    config.config,
    {
      executor,
      inspector: ctx.execution.inspector,
      fs: ctx.execution.fs,
      clock: ctx.planning.clock,
      generateId: createExecutionIdGenerator({ clock: ctx.planning.clock, random: ctx.execution.random }),
      ...(ctx.execution.reader !== undefined ? { reader: ctx.execution.reader } : {}),
      ...(ctx.execution.safety !== undefined ? { safety: ctx.execution.safety } : {}),
    },
    { ...options, acceptReview: parsed.acceptReview },
  );
  if (!executed.ok) {
    ctx.stderr(describeExecutionError(executed.error));
    return 1;
  }
  const result = executed.value;

  // 4. Save and print.
  const warnings = saveRun(result, plan, config.config.runsDir, ctx);
  for (const warning of warnings) ctx.stderr(warning);
  if (warnings.length === 0 && !parsed.json) ctx.stderr(`Saved ${path.join(config.config.runsDir, `${result.executionId}.json`)}`);
  ctx.stdout(parsed.json ? JSON.stringify(result, null, 2) : formatExecutionResult(result));
  return EXECUTE_EXIT_CODES[result.status];
}
