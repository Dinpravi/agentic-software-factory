import { loadConfig, type Env } from '../factory/config.js';
import { createReportIdGenerator, generateTicketReport, renderReportMarkdown } from '../factory/reporting/index.js';
import { RunsRepository } from '../factory/runs/repository.js';
import { FileTicketRepository, formatValidationIssues } from '../factory/tickets/index.js';
import { defaultSafetyEngine, type SafetyEngine } from '../safety/engine.js';
import { REPORT_FORMATS, type OverallStatus, type ReportFormat } from '../types/index.js';
import type { TicketCliDeps } from './ticket-commands.js';

export interface ReportCommandContext {
  readonly rootDir: string;
  readonly env: Env;
  /** Ticket storage (also used for the runs directory), clock and random IDs. */
  readonly tickets: TicketCliDeps;
  /** Defaults to the central policy; used only when no safety decision was recorded. */
  readonly safety?: SafetyEngine;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
}

export const REPORT_USAGE = `Usage:
  factory report <ticket-id> [--execution <execution-id>] [--format markdown|json]

  --execution  Report on this execution (default: the ticket's newest execution
               that changed files)
  --format     Output format printed to stdout (default: markdown)

Combines the stored ticket, plan, safety decision, execution result and
independent validation report into one report, and saves it to the runs
directory as <report-id>.json and <report-id>.md. Reads records only: it
never runs Claude Code, tests or tools, and never touches the workspace.

Exit codes follow the overall status: 0 completed, 1 failed (or an error),
2 usage, 3 needs_clarification, 4 blocked, 5 partially_completed,
6 not_verifiable.`;

export const REPORT_EXIT_CODES: Readonly<Record<OverallStatus, number>> = {
  completed: 0,
  failed: 1,
  needs_clarification: 3,
  blocked: 4,
  partially_completed: 5,
  not_verifiable: 6,
};

interface ParsedArgs {
  readonly ticketId: string;
  readonly executionId: string | undefined;
  readonly format: ReportFormat;
}

function parseArgs(args: readonly string[]): ParsedArgs | string {
  let executionId: string | undefined;
  let format: string = 'markdown';
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? '';
    if (arg === '--execution' || arg === '--format') {
      const value = args[++i];
      if (value === undefined) return `${arg} needs a value`;
      if (arg === '--execution') executionId = value;
      else format = value;
    } else if (arg.startsWith('--execution=')) executionId = arg.slice('--execution='.length);
    else if (arg.startsWith('--format=')) format = arg.slice('--format='.length);
    else if (arg === '--json') format = 'json';
    else if (arg.startsWith('-')) return `Unknown option: ${arg}`;
    else positional.push(arg);
  }
  if (positional.length !== 1) return 'Expected exactly one ticket ID';
  if (!(REPORT_FORMATS as readonly string[]).includes(format)) return `Unknown format "${format}" (expected ${REPORT_FORMATS.join(' or ')})`;
  return { ticketId: positional[0] ?? '', executionId, format: format as ReportFormat };
}

/** Runs `factory report ...` and returns the exit code. */
export function runReportCommand(args: readonly string[], ctx: ReportCommandContext): number {
  const parsed = parseArgs(args);
  if (typeof parsed === 'string') {
    ctx.stderr(`${parsed}\n\n${REPORT_USAGE}`);
    return 2;
  }
  const config = loadConfig(ctx.rootDir, ctx.env);
  if (!config.ok) {
    ctx.stderr(`Invalid configuration:\n${config.issues.map((i) => `  ${i.key} ${i.message}`).join('\n')}`);
    return 1;
  }

  const tickets = new FileTicketRepository(ctx.tickets.storage, config.config.ticketsDir);
  const runs = new RunsRepository(ctx.tickets.storage, config.config.runsDir);
  const generated = generateTicketReport(
    parsed.ticketId,
    parsed.executionId !== undefined ? { executionId: parsed.executionId } : {},
    {
      sources: {
        getTicket: (id) => tickets.get(id),
        findExecutions: (id) => runs.findExecutions(id),
        getExecutionResult: (id) => runs.getExecutionResult(id),
        getExecutionRecord: (id, ticket) => runs.getExecutionRecord(id, ticket),
        findValidations: (id) => runs.findValidations(id),
      },
      safety: ctx.safety ?? defaultSafetyEngine,
      clock: ctx.tickets.clock,
      generateId: createReportIdGenerator({ clock: ctx.tickets.clock, random: ctx.tickets.random }),
      env: ctx.env,
    },
  );
  if (!generated.ok) {
    const details = generated.error.issues ? `\n${formatValidationIssues(generated.error.issues)}` : '';
    ctx.stderr(`${generated.error.message}${details}`);
    return 1;
  }
  const report = generated.value;
  const markdown = renderReportMarkdown(report);
  for (const warning of report.recordWarnings) ctx.stderr(`Warning: ${warning}`);

  const saved = runs.saveReport(report, markdown);
  if (!saved.ok) ctx.stderr(`Could not save the report in ${config.config.runsDir}: ${saved.error.message}`);
  else ctx.stderr(`Saved ${saved.value.json} and ${saved.value.markdown}`);

  ctx.stdout(parsed.format === 'json' ? JSON.stringify(report, null, 2) : markdown);
  return REPORT_EXIT_CODES[report.overall.status];
}
