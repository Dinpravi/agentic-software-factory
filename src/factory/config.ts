import path from 'node:path';
import { isPathInside } from '../safety/paths.js';
import {
  LOG_LEVELS,
  PLANNER_PROVIDERS,
  type ConfigIssue,
  type ConfigResult,
  type LogLevel,
  type ClaudeCodeSettings,
  type ExecutionConfig,
  type PlannerConfig,
  type PlannerProviderName,
  type ValidationConfig,
} from '../types/index.js';

/**
 * Environment variables the factory reads. All are optional; defaults keep
 * every runtime directory inside the project root but outside `src/`.
 *
 * Credentials are deliberately NOT part of this configuration. When adapters
 * that need secrets are added, they must read them from the environment at
 * the point of use and never persist or log them.
 */
export const ENV_KEYS = {
  workspaceDir: 'FACTORY_WORKSPACE_DIR',
  ticketsDir: 'FACTORY_TICKETS_DIR',
  runsDir: 'FACTORY_RUNS_DIR',
  logLevel: 'FACTORY_LOG_LEVEL',
} as const;

export type Env = Readonly<Record<string, string | undefined>>;

function isLogLevel(value: string): value is LogLevel {
  return (LOG_LEVELS as readonly string[]).includes(value);
}

function readDir(
  env: Env,
  key: string,
  rootDir: string,
  fallback: string,
  issues: ConfigIssue[],
): string {
  const raw = env[key];
  if (raw === undefined) return path.join(rootDir, fallback);
  if (raw.trim() === '') {
    issues.push({ key, message: 'must not be empty when set' });
    return path.join(rootDir, fallback);
  }
  return path.resolve(rootDir, raw.trim());
}

/**
 * Builds and validates the factory configuration from environment variables.
 * Pure function: performs no I/O, so it is trivially testable.
 */
export function loadConfig(rootDir: string, env: Env): ConfigResult {
  const issues: ConfigIssue[] = [];
  const root = path.resolve(rootDir);
  const sourceDir = path.join(root, 'src');

  const workspaceDir = readDir(env, ENV_KEYS.workspaceDir, root, 'workspace', issues);
  const ticketsDir = readDir(env, ENV_KEYS.ticketsDir, root, 'tickets', issues);
  const runsDir = readDir(env, ENV_KEYS.runsDir, root, 'runs', issues);

  const rawLevel = (env[ENV_KEYS.logLevel] ?? 'info').trim().toLowerCase();
  let logLevel: LogLevel = 'info';
  if (isLogLevel(rawLevel)) {
    logLevel = rawLevel;
  } else {
    issues.push({
      key: ENV_KEYS.logLevel,
      message: `must be one of ${LOG_LEVELS.join(', ')} (got "${rawLevel}")`,
    });
  }

  // Safety: runtime directories must never overlap the factory source, and
  // must never be the project root itself (or an ancestor of it).
  const runtimeDirs: ReadonlyArray<readonly [string, string]> = [
    [ENV_KEYS.workspaceDir, workspaceDir],
    [ENV_KEYS.ticketsDir, ticketsDir],
    [ENV_KEYS.runsDir, runsDir],
  ];
  // The root check comes first: the root always contains src/, so testing
  // overlap first would report a root/ancestor path with the wrong reason.
  for (const [key, dir] of runtimeDirs) {
    if (isPathInside(dir, root)) {
      issues.push({ key, message: `must not be the project root or one of its ancestors (${dir})` });
    } else if (isPathInside(sourceDir, dir)) {
      issues.push({ key, message: `must not overlap the factory source directory (${sourceDir})` });
    }
  }

  if (issues.length > 0) return { ok: false, issues };

  return {
    ok: true,
    config: { rootDir: root, sourceDir, workspaceDir, ticketsDir, runsDir, logLevel },
  };
}

export const PLANNER_ENV_KEYS = {
  provider: 'FACTORY_PLANNER_PROVIDER',
  claudeExecutable: 'FACTORY_CLAUDE_EXECUTABLE',
  claudeTimeoutMs: 'FACTORY_CLAUDE_TIMEOUT_MS',
  claudeModel: 'FACTORY_CLAUDE_MODEL',
  claudeMaxBudgetUsd: 'FACTORY_CLAUDE_MAX_BUDGET_USD',
} as const;

/** Planning a ticket is one model call; five minutes covers large tickets with room to spare. */
export const DEFAULT_CLAUDE_TIMEOUT_MS = 300_000;
export const MIN_CLAUDE_TIMEOUT_MS = 1_000;
export const MAX_CLAUDE_TIMEOUT_MS = 3_600_000;
export const DEFAULT_CLAUDE_EXECUTABLE = 'claude';
/** Aliases ("opus") and full names ("claude-opus-5-5"); never starts with "-", so it cannot become a flag. */
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:@/[\]-]{0,99}$/;

function isPlannerProviderName(value: string): value is PlannerProviderName {
  return (PLANNER_PROVIDERS as readonly string[]).includes(value);
}

type Issues = ConfigIssue[];

/** A trimmed value, or undefined when unset. A blank value is reported. */
function readSet(env: Env, key: string, issues: Issues): string | undefined {
  const raw = env[key];
  if (raw === undefined) return undefined;
  if (raw.trim() === '') {
    issues.push({ key, message: 'must not be empty when set' });
    return undefined;
  }
  return raw.trim();
}

function readExecutable(rootDir: string, env: Env, issues: Issues): string {
  const raw = readSet(env, PLANNER_ENV_KEYS.claudeExecutable, issues);
  if (raw === undefined) return DEFAULT_CLAUDE_EXECUTABLE;
  if (raw.includes('\0')) {
    issues.push({ key: PLANNER_ENV_KEYS.claudeExecutable, message: 'must not contain NUL characters' });
    return DEFAULT_CLAUDE_EXECUTABLE;
  }
  // A bare name is looked up on PATH; a relative path is taken from the project root,
  // because the CLI runs in a different working directory.
  return /[\\/]/.test(raw) ? path.resolve(rootDir, raw) : raw;
}

function readTimeout(env: Env, key: string, fallback: number, max: number, issues: Issues): number {
  const raw = readSet(env, key, issues);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (/^\d+$/.test(raw) && value >= MIN_CLAUDE_TIMEOUT_MS && value <= max) return value;
  issues.push({ key, message: `must be whole milliseconds between ${MIN_CLAUDE_TIMEOUT_MS} and ${max} (got "${raw}")` });
  return fallback;
}

function readModel(env: Env, issues: Issues): string | undefined {
  const model = readSet(env, PLANNER_ENV_KEYS.claudeModel, issues);
  if (model !== undefined && !MODEL_NAME.test(model)) {
    issues.push({ key: PLANNER_ENV_KEYS.claudeModel, message: `is not a valid model name (got "${model}")` });
  }
  return model;
}

function readBudget(env: Env, key: string, issues: Issues): number | undefined {
  const raw = readSet(env, key, issues);
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (/^\d+(?:\.\d+)?$/.test(raw) && value > 0 && value <= 1000) return value;
  issues.push({ key, message: `must be a positive amount in USD up to 1000 (got "${raw}")` });
  return undefined;
}

function claudeSettings(executable: string, timeoutMs: number, model: string | undefined, maxBudgetUsd: number | undefined): ClaudeCodeSettings {
  return {
    executable,
    timeoutMs,
    ...(model !== undefined ? { model } : {}),
    ...(maxBudgetUsd !== undefined ? { maxBudgetUsd } : {}),
  };
}

/**
 * Reads planner settings from the environment. Pure, like `loadConfig`.
 * Holds no credentials: Claude Code authenticates with the user's own login.
 */
export function loadPlannerConfig(
  rootDir: string,
  env: Env,
): { readonly ok: true; readonly config: PlannerConfig } | { readonly ok: false; readonly issues: readonly ConfigIssue[] } {
  const issues: Issues = [];
  let provider: PlannerProviderName = 'rule-based';
  const rawProvider = readSet(env, PLANNER_ENV_KEYS.provider, issues);
  if (rawProvider !== undefined) {
    if (isPlannerProviderName(rawProvider)) provider = rawProvider;
    else issues.push({ key: PLANNER_ENV_KEYS.provider, message: `must be one of ${PLANNER_PROVIDERS.join(', ')} (got "${rawProvider}")` });
  }
  const executable = readExecutable(rootDir, env, issues);
  const timeoutMs = readTimeout(env, PLANNER_ENV_KEYS.claudeTimeoutMs, DEFAULT_CLAUDE_TIMEOUT_MS, MAX_CLAUDE_TIMEOUT_MS, issues);
  const model = readModel(env, issues);
  const maxBudgetUsd = readBudget(env, PLANNER_ENV_KEYS.claudeMaxBudgetUsd, issues);

  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, config: { provider, claude: claudeSettings(executable, timeoutMs, model, maxBudgetUsd) } };
}

export const EXECUTION_ENV_KEYS = {
  claudeTimeoutMs: 'FACTORY_CLAUDE_EXECUTION_TIMEOUT_MS',
  claudeMaxBudgetUsd: 'FACTORY_CLAUDE_EXECUTION_MAX_BUDGET_USD',
} as const;

/** Implementing a plan takes many tool calls; 30 minutes by default, up to 4 hours. */
export const DEFAULT_CLAUDE_EXECUTION_TIMEOUT_MS = 1_800_000;
export const MAX_CLAUDE_EXECUTION_TIMEOUT_MS = 14_400_000;

/**
 * Reads execution settings. The executable and model are shared with the
 * planner (FACTORY_CLAUDE_EXECUTABLE, FACTORY_CLAUDE_MODEL); execution has
 * its own timeout and spending cap. The workspace is FactoryConfig.workspaceDir.
 */
export function loadExecutionConfig(
  rootDir: string,
  env: Env,
): { readonly ok: true; readonly config: ExecutionConfig } | { readonly ok: false; readonly issues: readonly ConfigIssue[] } {
  const issues: Issues = [];
  const executable = readExecutable(rootDir, env, issues);
  const timeoutMs = readTimeout(env, EXECUTION_ENV_KEYS.claudeTimeoutMs, DEFAULT_CLAUDE_EXECUTION_TIMEOUT_MS, MAX_CLAUDE_EXECUTION_TIMEOUT_MS, issues);
  const model = readModel(env, issues);
  const maxBudgetUsd = readBudget(env, EXECUTION_ENV_KEYS.claudeMaxBudgetUsd, issues);
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, config: { claude: claudeSettings(executable, timeoutMs, model, maxBudgetUsd) } };
}

/** Environment variables for `factory validate`. */
export const VALIDATION_ENV_KEYS = {
  testTimeoutMs: 'FACTORY_VALIDATION_TEST_TIMEOUT_MS',
} as const;

export const DEFAULT_VALIDATION_TEST_TIMEOUT_MS = 120_000;
export const MAX_VALIDATION_TEST_TIMEOUT_MS = 1_800_000;

/**
 * Validation settings. Whether tests run at all is not configurable here:
 * it is an explicit per-run choice (`factory validate --run-tests`).
 */
export function loadValidationConfig(
  env: Env,
): { readonly ok: true; readonly config: ValidationConfig } | { readonly ok: false; readonly issues: readonly ConfigIssue[] } {
  const issues: Issues = [];
  const testTimeoutMs = readTimeout(env, VALIDATION_ENV_KEYS.testTimeoutMs, DEFAULT_VALIDATION_TEST_TIMEOUT_MS, MAX_VALIDATION_TEST_TIMEOUT_MS, issues);
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, config: { testTimeoutMs } };
}
