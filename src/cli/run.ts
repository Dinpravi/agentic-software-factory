import { nodeFileSystem } from '../adapters/filesystem.js';
import { nodeRuntime } from '../adapters/runtime.js';
import { loadConfig, type Env } from '../factory/config.js';
import { formatHealthReport, runHealthCheck, type HealthDeps } from '../factory/health.js';

export interface CliContext {
  readonly rootDir: string;
  readonly env: Env;
  readonly deps: HealthDeps;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
}

export const USAGE = `Usage: factory <command> [options]

Commands:
  health [--json]   Verify the factory environment is ready
  help              Show this message`;

/**
 * Executes a CLI invocation and returns the process exit code.
 * Kept free of `process` access so it can be tested directly.
 */
export function runCli(argv: readonly string[], ctx: CliContext): number {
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
