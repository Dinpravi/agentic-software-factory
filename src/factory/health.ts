import type { FileSystemPort } from '../adapters/filesystem.js';
import type { RuntimePort } from '../adapters/runtime.js';
import { arePathsDisjoint } from '../safety/paths.js';
import type { CheckResult, ConfigResult, HealthReport } from '../types/index.js';

/**
 * Supported Node.js versions. Must stay identical to `engines.node` in
 * package.json (a unit test enforces this). The range is dictated by Vitest 5.
 *
 * `caret` = same major, at or above the given minor/patch (npm `^x.y.z`).
 * `atLeast` = this version or any later one (npm `>=x.y.z`).
 */
export const SUPPORTED_NODE_RANGES = [
  { kind: 'caret', version: [22, 12, 0] },
  { kind: 'caret', version: [24, 0, 0] },
  { kind: 'atLeast', version: [26, 0, 0] },
] as const satisfies ReadonlyArray<{
  kind: 'caret' | 'atLeast';
  version: readonly [number, number, number];
}>;

/** The supported ranges in npm `engines` syntax, e.g. "^22.12.0 || ^24.0.0 || >=26.0.0". */
export const SUPPORTED_NODE_ENGINES = SUPPORTED_NODE_RANGES.map(
  (r) => `${r.kind === 'caret' ? '^' : '>='}${r.version.join('.')}`,
).join(' || ');

type Version = readonly [number, number, number];

/**
 * Parses "22.12.0", "v22.12.0" or "22.12.0-nightly..." into [major, minor, patch].
 * Returns null for anything malformed.
 */
export function parseNodeVersion(raw: string): Version | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(raw.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export interface HealthDeps {
  readonly fs: FileSystemPort;
  readonly runtime: RuntimePort;
}

/** Compares two versions. Returns <0, 0 or >0 like a sort comparator. */
export function compareVersions(a: Version, b: Version): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** True when `raw` falls inside one of {@link SUPPORTED_NODE_RANGES}. */
export function isSupportedNodeVersion(raw: string): boolean {
  const v = parseNodeVersion(raw);
  if (v === null) return false;
  return SUPPORTED_NODE_RANGES.some((range) =>
    range.kind === 'caret'
      ? v[0] === range.version[0] && compareVersions(v, range.version) >= 0
      : compareVersions(v, range.version) >= 0,
  );
}

function pass(name: string, message: string): CheckResult {
  return { name, status: 'pass', message };
}

function fail(name: string, message: string): CheckResult {
  return { name, status: 'fail', message };
}

export function checkNodeVersion(runtime: RuntimePort): CheckResult {
  const name = 'node-version';
  return isSupportedNodeVersion(runtime.nodeVersion)
    ? pass(name, `Node.js ${runtime.nodeVersion} (supported: ${SUPPORTED_NODE_ENGINES})`)
    : fail(
        name,
        `Node.js ${runtime.nodeVersion} is not supported; required: ${SUPPORTED_NODE_ENGINES}`,
      );
}

function checkDirectory(
  fs: FileSystemPort,
  label: string,
  dir: string,
  requireWritable: boolean,
): CheckResult {
  const name = `directory:${label}`;
  if (!fs.isDirectory(dir)) return fail(name, `${dir} does not exist or is not a directory`);
  if (!requireWritable) return pass(name, `${dir} exists`);
  if (!fs.isWritable(dir)) return fail(name, `${dir} is not writable`);
  return pass(name, `${dir} exists and is writable`);
}

/**
 * Runs every readiness check and aggregates the result.
 * Never throws: each failure is reported as a failed check.
 */
export function runHealthCheck(configResult: ConfigResult, deps: HealthDeps): HealthReport {
  const checks: CheckResult[] = [checkNodeVersion(deps.runtime)];

  if (!configResult.ok) {
    const details = configResult.issues.map((i) => `${i.key} ${i.message}`).join('; ');
    checks.push(fail('configuration', `Invalid configuration: ${details}`));
  } else {
    const { config } = configResult;
    checks.push(pass('configuration', `Configuration valid (log level: ${config.logLevel})`));
    // The factory only reads its own source; it writes to workspace, tickets and runs.
    checks.push(checkDirectory(deps.fs, 'source', config.sourceDir, false));
    checks.push(checkDirectory(deps.fs, 'workspace', config.workspaceDir, true));
    checks.push(checkDirectory(deps.fs, 'tickets', config.ticketsDir, true));
    checks.push(checkDirectory(deps.fs, 'runs', config.runsDir, true));
    checks.push(
      arePathsDisjoint(config.workspaceDir, config.sourceDir)
        ? pass('workspace-isolation', 'Workspace is separate from factory source')
        : fail('workspace-isolation', 'Workspace overlaps factory source'),
    );
  }

  return { healthy: checks.every((c) => c.status === 'pass'), checks };
}

export function formatHealthReport(report: HealthReport): string {
  const lines = report.checks.map(
    (c) => `  ${c.status === 'pass' ? '[PASS]' : '[FAIL]'} ${c.name}: ${c.message}`,
  );
  const summary = report.healthy
    ? 'Factory environment is ready.'
    : 'Factory environment is NOT ready.';
  return ['Software Factory health check', ...lines, '', summary].join('\n');
}
