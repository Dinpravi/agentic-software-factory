import path from 'node:path';
import { isPathInside } from '../safety/paths.js';
import { LOG_LEVELS, type ConfigIssue, type ConfigResult, type LogLevel } from '../types/index.js';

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
