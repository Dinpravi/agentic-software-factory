import path from 'node:path';
import { isPathInside } from '../safety/paths.js';
import {
  LOG_LEVELS,
  PLANNER_PROVIDERS,
  type ConfigIssue,
  type ConfigResult,
  type LogLevel,
  type PlannerConfig,
  type PlannerProviderName,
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

/**
 * Reads planner settings from the environment. Pure, like `loadConfig`.
 * Holds no credentials: Claude Code authenticates with the user's own login.
 */
export function loadPlannerConfig(
  rootDir: string,
  env: Env,
): { readonly ok: true; readonly config: PlannerConfig } | { readonly ok: false; readonly issues: readonly ConfigIssue[] } {
  const issues: ConfigIssue[] = [];
  const set = (key: string): string | undefined => {
    const raw = env[key];
    if (raw === undefined) return undefined;
    if (raw.trim() === '') {
      issues.push({ key, message: 'must not be empty when set' });
      return undefined;
    }
    return raw.trim();
  };

  let provider: PlannerProviderName = 'rule-based';
  const rawProvider = set(PLANNER_ENV_KEYS.provider);
  if (rawProvider !== undefined) {
    if (isPlannerProviderName(rawProvider)) provider = rawProvider;
    else issues.push({ key: PLANNER_ENV_KEYS.provider, message: `must be one of ${PLANNER_PROVIDERS.join(', ')} (got "${rawProvider}")` });
  }

  let executable = DEFAULT_CLAUDE_EXECUTABLE;
  const rawExecutable = set(PLANNER_ENV_KEYS.claudeExecutable);
  if (rawExecutable !== undefined) {
    if (rawExecutable.includes('\0')) {
      issues.push({ key: PLANNER_ENV_KEYS.claudeExecutable, message: 'must not contain NUL characters' });
    } else {
      // A bare name is looked up on PATH; a relative path is taken from the project root,
      // because the CLI runs in a neutral working directory.
      executable = /[\\/]/.test(rawExecutable) ? path.resolve(rootDir, rawExecutable) : rawExecutable;
    }
  }

  let timeoutMs = DEFAULT_CLAUDE_TIMEOUT_MS;
  const rawTimeout = set(PLANNER_ENV_KEYS.claudeTimeoutMs);
  if (rawTimeout !== undefined) {
    const value = Number(rawTimeout);
    if (/^\d+$/.test(rawTimeout) && value >= MIN_CLAUDE_TIMEOUT_MS && value <= MAX_CLAUDE_TIMEOUT_MS) timeoutMs = value;
    else issues.push({ key: PLANNER_ENV_KEYS.claudeTimeoutMs, message: `must be whole milliseconds between ${MIN_CLAUDE_TIMEOUT_MS} and ${MAX_CLAUDE_TIMEOUT_MS} (got "${rawTimeout}")` });
  }

  const model = set(PLANNER_ENV_KEYS.claudeModel);
  if (model !== undefined && !MODEL_NAME.test(model)) {
    issues.push({ key: PLANNER_ENV_KEYS.claudeModel, message: `is not a valid model name (got "${model}")` });
  }

  let maxBudgetUsd: number | undefined;
  const rawBudget = set(PLANNER_ENV_KEYS.claudeMaxBudgetUsd);
  if (rawBudget !== undefined) {
    const value = Number(rawBudget);
    if (/^\d+(?:\.\d+)?$/.test(rawBudget) && value > 0 && value <= 1000) maxBudgetUsd = value;
    else issues.push({ key: PLANNER_ENV_KEYS.claudeMaxBudgetUsd, message: `must be a positive amount in USD up to 1000 (got "${rawBudget}")` });
  }

  if (issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    config: {
      provider,
      claude: {
        executable,
        timeoutMs,
        ...(model !== undefined ? { model } : {}),
        ...(maxBudgetUsd !== undefined ? { maxBudgetUsd } : {}),
      },
    },
  };
}
