import type { FileSystemPort } from '../adapters/filesystem.js';
import type { RandomPort } from '../adapters/random.js';
import { nodeSandboxFlags } from '../adapters/validation/node-permissions.js';
import { createSyntaxValidator, type TypeScriptSupport } from '../adapters/validation/syntax-validator.js';
import { createTestRunner } from '../adapters/validation/test-runner.js';
import type { WorkspaceInspectorPort } from '../adapters/workspace.js';
import type { WorkspaceReaderPort } from '../factory/validation/port.js';
import { loadConfig, loadValidationConfig, type Env } from '../factory/config.js';
import { RunsRepository } from '../factory/runs/repository.js';
import { FileTicketRepository, formatValidationIssues } from '../factory/tickets/index.js';
import { createValidationIdGenerator, describeValidationError, validateExecution } from '../factory/validation/index.js';
import type { ExecutionResult, ValidationResult, ValidationStatus } from '../types/index.js';
import { EXIT_CANCELLED, type PlanCliDeps } from './plan-commands.js';

export interface ValidationCliDeps {
  readonly reader: WorkspaceReaderPort;
  readonly random: RandomPort;
  /** The factory's own Node.js executable (process.execPath). */
  readonly nodeExecutable: string;
  /** Flags this Node.js accepts (process.allowedNodeEnvironmentFlags). */
  readonly nodeFlags: ReadonlySet<string>;
  readonly loadTypeScript: () => Promise<TypeScriptSupport | undefined>;
}

export interface ValidateCommandContext {
  readonly rootDir: string;
  readonly env: Env;
  /** Ticket storage, clock and process runner. */
  readonly planning: PlanCliDeps;
  /** Workspace inspector and directory checks (shared with execution). */
  readonly execution: { readonly inspector: WorkspaceInspectorPort; readonly fs: FileSystemPort };
  readonly validation: ValidationCliDeps;
  readonly signal?: AbortSignal;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
}

export const VALIDATE_USAGE = `Usage:
  factory validate <ticket-id> [--execution <execution-id>] [--run-tests] [--json]

  --execution  Validate this execution (default: the ticket's latest execution
               that changed files)
  --run-tests  Allow running test files that pass the test policy (default: off;
               generated code is untrusted and is never run without this flag)
  --json       Print the validation result as JSON

Independently validates what an execution left in the workspace and saves the
report to the runs directory. The execution provider's report is not evidence.`;

/** Exit codes for `factory validate`. Usage errors exit 2; invalid inputs exit 1. */
export const VALIDATE_EXIT_CODES: Readonly<Record<ValidationStatus, number>> = {
  passed: 0,
  failed: 1,
  not_verifiable: 3,
  blocked: 4,
  partially_passed: 5,
  cancelled: EXIT_CANCELLED,
};

export function formatValidationResult(result: ValidationResult): string {
  const lines = [
    `Validation ${result.validationId} for ${result.ticketId} (execution ${result.executionId})  [${result.status}]`,
    `Workspace: ${result.workspace}`,
    `Started: ${result.startedAt}  Finished: ${result.completedAt}`,
    `Test execution: ${result.testPolicy.execution}`,
    `Checks: ${result.checksPassed.length} passed, ${result.checksFailed.length} failed, ${result.checksSkipped.length} skipped ` +
      `(tested ${result.evidence.basis.tested}, statically inspected ${result.evidence.basis.static}, ` +
      `not tested ${result.evidence.basis.not_tested}, not supported ${result.evidence.basis.not_supported})`,
  ];
  const section = (title: string, items: readonly string[]) => {
    if (items.length === 0) return;
    lines.push(`${title}:`, ...items.map((i) => `  ${i}`));
  };
  section('Failed checks', result.checks.filter((c) => c.status === 'failed').map((c) => `${c.id}: ${c.message}`));
  section('Files', result.files.map((f) => `${f.change.padEnd(8)} ${f.path}  [${f.status}; syntax ${f.syntax.replace('_', ' ')}]`));
  section('Tests', result.tests.map((t) => {
    const cases = t.cases.length > 0 ? `, ${t.cases.filter((c) => c.passed).length}/${t.cases.length} cases passed` : '';
    return t.status === 'not_run' ? `${t.file}  ${t.reason ?? 'not run'}` : `${t.file}  ${t.status}${t.exitCode !== undefined ? ` (exit code ${t.exitCode}${cases})` : ''}${t.status !== 'passed' && t.reason ? `: ${t.reason}` : ''}`;
  }));
  section('Acceptance criteria', result.acceptanceCriteria.flatMap((c) => [`${c.id} ${c.status}: ${c.description}`, `    ${c.reason}`, ...c.evidence.map((e) => `    evidence: ${e}`)]));
  section('Warnings', result.warnings);
  section('Errors', result.errors.map((e) => `${e.code}: ${e.message}`));
  lines.push("Evidence: the validator's own checks only; the execution provider's claims were not used.");
  return lines.join('\n');
}

interface ParsedArgs {
  readonly ticketId: string;
  readonly executionId: string | undefined;
  readonly runTests: boolean;
  readonly json: boolean;
}

function parseArgs(args: readonly string[]): ParsedArgs | string {
  let executionId: string | undefined;
  let runTests = false;
  let json = false;
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? '';
    if (arg === '--json') json = true;
    else if (arg === '--run-tests') runTests = true;
    else if (arg === '--execution') {
      executionId = args[++i];
      if (executionId === undefined) return '--execution needs a value';
    } else if (arg.startsWith('--execution=')) executionId = arg.slice('--execution='.length);
    else if (arg.startsWith('-')) return `Unknown option: ${arg}`;
    else positional.push(arg);
  }
  if (positional.length !== 1) return 'Expected exactly one ticket ID';
  return { ticketId: positional[0] ?? '', executionId, runTests, json };
}

/**
 * Runs `factory validate ...`: load the ticket, its execution result and
 * record, validate the workspace independently, save and print the report.
 */
export async function runValidateCommand(args: readonly string[], ctx: ValidateCommandContext): Promise<number> {
  const parsed = parseArgs(args);
  if (typeof parsed === 'string') {
    ctx.stderr(`${parsed}\n\n${VALIDATE_USAGE}`);
    return 2;
  }
  const config = loadConfig(ctx.rootDir, ctx.env);
  const validationConfig = loadValidationConfig(ctx.env);
  if (!config.ok || !validationConfig.ok) {
    const issues = [...(config.ok ? [] : config.issues), ...(validationConfig.ok ? [] : validationConfig.issues)];
    ctx.stderr(`Invalid configuration:\n${issues.map((i) => `  ${i.key} ${i.message}`).join('\n')}`);
    return 1;
  }

  const tickets = new FileTicketRepository(ctx.planning.storage, config.config.ticketsDir);
  const ticket = tickets.get(parsed.ticketId);
  if (!ticket.ok) {
    const details = ticket.error.issues ? `\n${formatValidationIssues(ticket.error.issues)}` : '';
    ctx.stderr(`${ticket.error.message}${details}`);
    return 1;
  }

  // Find the execution to validate.
  const runs = new RunsRepository(ctx.planning.storage, config.config.runsDir);
  let execution: ExecutionResult;
  if (parsed.executionId !== undefined) {
    const found = runs.getExecutionResult(parsed.executionId);
    if (!found.ok) {
      const details = found.error.issues ? `\n${formatValidationIssues(found.error.issues)}` : '';
      ctx.stderr(`${found.error.message}${details}${found.error.code === 'not_found' ? '\nValidation cannot proceed without an execution.' : ''}`);
      return found.error.code === 'not_found' ? VALIDATE_EXIT_CODES.blocked : 1;
    }
    if (found.value.ticketId !== ticket.value.id) {
      ctx.stderr(`Execution ${found.value.executionId} belongs to ticket ${found.value.ticketId}, not ${ticket.value.id}.`);
      return 1;
    }
    execution = found.value;
  } else {
    const found = runs.findExecutions(ticket.value.id);
    if (!found.ok) {
      ctx.stderr(found.error.message);
      return 1;
    }
    for (const skipped of found.value.skipped) ctx.stderr(`Skipped ${skipped.file}: ${skipped.reason}`);
    // The newest execution that changed files; else the newest one (which then has nothing to validate).
    const changedFiles = (e: ExecutionResult) => e.files.created.length + e.files.modified.length + e.files.deleted.length > 0;
    const latest = found.value.executions.find(changedFiles) ?? found.value.executions[0];
    if (latest !== undefined && latest !== found.value.executions[0]) {
      ctx.stderr(`Using execution ${latest.executionId}, the latest that changed files (newer executions changed nothing).`);
    }
    if (latest === undefined) {
      ctx.stderr(`Ticket ${ticket.value.id} has not been executed (no execution result in ${config.config.runsDir}). Run "factory execute ${ticket.value.id} --provider claude" first; validation cannot proceed.`);
      return VALIDATE_EXIT_CODES.blocked;
    }
    execution = latest;
  }

  const record = runs.getExecutionRecord(execution.executionId, ticket.value);
  if (!record.ok) {
    const details = record.error.issues ? `\n${formatValidationIssues(record.error.issues)}` : '';
    const hint = record.error.code === 'not_found' ? '\nThe executed plan is unknown, so its acceptance criteria cannot be checked. Re-run "factory execute" to create a new execution with a record.' : '';
    ctx.stderr(`${record.error.message}${details}${hint}`);
    return record.error.code === 'not_found' ? VALIDATE_EXIT_CODES.blocked : 1;
  }

  // Validate.
  const sandbox = nodeSandboxFlags(ctx.validation.nodeFlags);
  const tools = {
    reader: ctx.validation.reader,
    syntax: createSyntaxValidator({ runner: ctx.planning.processRunner, nodeExecutable: ctx.validation.nodeExecutable, sandbox, loadTypeScript: ctx.validation.loadTypeScript }),
    tests: createTestRunner({ runner: ctx.planning.processRunner, nodeExecutable: ctx.validation.nodeExecutable, sandbox }),
  };
  if (!parsed.json) ctx.stderr(`Validating execution ${execution.executionId} of ${ticket.value.id} in ${execution.workspace}${parsed.runTests ? ' (test execution enabled)' : ''}...`);
  const validated = await validateExecution(
    { ticket: ticket.value, execution, record: record.value },
    config.config,
    {
      ...tools,
      inspector: ctx.execution.inspector,
      fs: ctx.execution.fs,
      clock: ctx.planning.clock,
      generateId: createValidationIdGenerator({ clock: ctx.planning.clock, random: ctx.validation.random }),
    },
    { runTests: parsed.runTests, testTimeoutMs: validationConfig.config.testTimeoutMs, ...(ctx.signal ? { signal: ctx.signal } : {}) },
  );
  if (!validated.ok) {
    ctx.stderr(describeValidationError(validated.error));
    return 1;
  }
  const result = validated.value;

  const saved = runs.saveValidationResult(result);
  if (!saved.ok) ctx.stderr(`Could not save the validation report in ${config.config.runsDir}: ${saved.error.message}`);
  else if (!parsed.json) ctx.stderr(`Saved ${saved.value}`);
  ctx.stdout(parsed.json ? JSON.stringify(result, null, 2) : formatValidationResult(result));
  return VALIDATE_EXIT_CODES[result.status];
}
