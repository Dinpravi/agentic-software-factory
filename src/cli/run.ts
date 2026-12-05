import os from 'node:os';
import { systemClock } from '../adapters/clock.js';
import { nodeFileSystem } from '../adapters/filesystem.js';
import { cryptoRandom } from '../adapters/random.js';
import { nodeProcessRunner } from '../adapters/process.js';
import { nodeRuntime } from '../adapters/runtime.js';
import { loadInstalledTypeScript } from '../adapters/validation/syntax-validator.js';
import { nodeWorkspaceReader } from '../adapters/validation/workspace-reader.js';
import { nodeWorkspaceInspector } from '../adapters/workspace.js';
import { loadConfig, type Env } from '../factory/config.js';
import { formatHealthReport, runHealthCheck, type HealthDeps } from '../factory/health.js';
import { runExecuteCommand, type ExecutionCliDeps } from './execute-commands.js';
import { runPlanCommand, type PlanCliDeps } from './plan-commands.js';
import { runReportCommand } from './report-commands.js';
import { runSafetyCommand } from './safety-commands.js';
import { runValidateCommand, type ValidationCliDeps } from './validate-commands.js';
import { runTicketCommand, type TicketCliDeps } from './ticket-commands.js';

export interface CliContext {
  readonly rootDir: string;
  /** Directory relative file arguments are resolved against. */
  readonly cwd: string;
  readonly env: Env;
  readonly deps: HealthDeps;
  readonly tickets: TicketCliDeps;
  readonly planning: PlanCliDeps;
  readonly execution: ExecutionCliDeps;
  readonly validation: ValidationCliDeps;
  /** Aborted when the user interrupts (Ctrl+C); cancels long-running work. */
  readonly signal?: AbortSignal;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
}

export const USAGE = `Usage: factory <command> [options]

Commands:
  health [--json]            Verify the factory environment is ready
  ticket add <file> [--json] Parse a plain-text ticket and store it
  ticket show <id> [--json]  Show a stored ticket
  ticket list [--json]       List stored tickets
  plan <ticket-id> [--provider rule-based|claude] [--fallback] [--json]
                             Plan a stored ticket (prints the plan; writes nothing)
  safety <ticket-id> [--json] | safety --policies
                             Assess a ticket against the safety policy (or list the policies)
  execute <ticket-id> --provider claude [--planner rule-based|claude] [--accept-review] [--json]
                             Plan a ticket and implement it in the workspace
  validate <ticket-id> [--execution <id>] [--run-tests] [--json]
                             Independently validate an executed ticket
  report <ticket-id> [--execution <id>] [--format markdown|json]
                             Report a ticket's lifecycle (saved to the runs directory)
  help                       Show this message`;

/**
 * Executes a CLI invocation and returns the process exit code.
 * Kept free of `process` access so it can be tested directly.
 * Synchronous commands return a number; `plan`, `execute` and `validate` return a promise.
 */
export function runCli(argv: readonly string[], ctx: CliContext): number | Promise<number> {
  const [command, ...rest] = argv;

  switch (command) {
    case 'health': {
      const unknown = rest.filter((a) => a !== '--json');
      if (unknown.length > 0) {
        ctx.stderr(`Unknown option(s) for health: ${unknown.join(' ')}\n\n${USAGE}`);
        return 2;
      }
      const report = runHealthCheck(loadConfig(ctx.rootDir, ctx.env), ctx.deps);
      ctx.stdout(rest.includes('--json') ? JSON.stringify(report, null, 2) : formatHealthReport(report));
      return report.healthy ? 0 : 1;
    }
    case 'ticket':
      return runTicketCommand(rest, ctx);
    case 'plan':
      return runPlanCommand(rest, ctx);
    case 'safety':
      return runSafetyCommand(rest, ctx);
    case 'execute':
      return runExecuteCommand(rest, ctx);
    case 'validate':
      return runValidateCommand(rest, ctx);
    case 'report':
      return runReportCommand(rest, ctx);
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      ctx.stdout(USAGE);
      return command === undefined ? 2 : 0;
    default:
      ctx.stderr(`Unknown command: ${command}\n\n${USAGE}`);
      return 2;
  }
}

export const defaultDeps: HealthDeps = { fs: nodeFileSystem, runtime: nodeRuntime };

export const defaultTicketDeps: TicketCliDeps = {
  storage: nodeFileSystem,
  clock: systemClock,
  random: cryptoRandom,
};

/**
 * Planning dependencies. The Claude Code provider is created from these per
 * run (see plan-commands.ts); the planner service never knows about Claude.
 * Claude Code runs in the system temp directory, away from the project.
 */
export const defaultPlanDeps: PlanCliDeps = {
  storage: nodeFileSystem,
  clock: systemClock,
  processRunner: nodeProcessRunner,
  claudeWorkDir: os.tmpdir(),
};

/** Execution dependencies: workspace inspection, content reads for the secret scan, and execution IDs. */
export const defaultExecutionDeps: ExecutionCliDeps = {
  inspector: nodeWorkspaceInspector,
  fs: nodeFileSystem,
  random: cryptoRandom,
  reader: nodeWorkspaceReader,
};

/**
 * Validation dependencies. Syntax checks and approved tests run with the
 * factory's own Node.js (never one from the workspace or PATH).
 */
export const defaultValidationDeps: ValidationCliDeps = {
  reader: nodeWorkspaceReader,
  random: cryptoRandom,
  nodeExecutable: process.execPath,
  nodeFlags: process.allowedNodeEnvironmentFlags,
  loadTypeScript: loadInstalledTypeScript,
};
