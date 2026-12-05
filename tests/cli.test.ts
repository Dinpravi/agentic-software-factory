import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli, type CliContext } from '../src/cli/run.js';
import type { HealthReport } from '../src/types/index.js';
import { noProcessRunner } from './support/process.js';
import { noExecutionDeps, noValidationDeps } from './support/workspace.js';
import { MemoryFileStorage, fixedClock, sequenceRandom } from './support/fakes.js';

const ROOT = path.resolve('/virtual/factory');
const dirs = ['src', 'workspace', 'tickets', 'runs'].map((d) => path.join(ROOT, d));

function makeContext(env: Record<string, string> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const ctx: CliContext = {
    rootDir: ROOT,
    cwd: ROOT,
    env,
    tickets: { storage: new MemoryFileStorage(), clock: fixedClock(), random: sequenceRandom() },
    planning: { storage: new MemoryFileStorage(), clock: fixedClock(), processRunner: noProcessRunner(), claudeWorkDir: '/virtual/tmp' },
    execution: noExecutionDeps(),
    validation: noValidationDeps(),
    deps: {
      fs: { isDirectory: (p) => dirs.includes(p), isWritable: (p) => dirs.includes(p) },
      runtime: { nodeVersion: '24.0.0' },
    },
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
  };
  return { ctx, out, err };
}

describe('runCli', () => {
  it('health exits 0 and reports readiness when healthy', () => {
    const { ctx, out } = makeContext();
    expect(runCli(['health'], ctx)).toBe(0);
    expect(out.join('\n')).toContain('Factory environment is ready.');
  });

  it('health exits 1 when configuration is invalid', () => {
    const { ctx, out } = makeContext({ FACTORY_LOG_LEVEL: 'nope' });
    expect(runCli(['health'], ctx)).toBe(1);
    expect(out.join('\n')).toContain('NOT ready');
  });

  it('health --json emits a parseable report', () => {
    const { ctx, out } = makeContext();
    expect(runCli(['health', '--json'], ctx)).toBe(0);
    const report = JSON.parse(out.join('')) as HealthReport;
    expect(report.healthy).toBe(true);
    expect(report.checks.length).toBeGreaterThan(0);
  });

  it('rejects unknown health options', () => {
    const { ctx, err } = makeContext();
    expect(runCli(['health', '--bogus'], ctx)).toBe(2);
    expect(err.join('')).toContain('--bogus');
  });

  it('rejects unknown commands with exit code 2', () => {
    const { ctx, err } = makeContext();
    expect(runCli(['launch'], ctx)).toBe(2);
    expect(err.join('')).toContain('Unknown command: launch');
  });

  it('prints usage for help', () => {
    const { ctx, out } = makeContext();
    expect(runCli(['help'], ctx)).toBe(0);
    expect(out.join('')).toContain('Usage: factory');
  });

  it('prints usage and exits 2 when no command is given', () => {
    const { ctx, out } = makeContext();
    expect(runCli([], ctx)).toBe(2);
    expect(out.join('')).toContain('Usage: factory');
  });

  it.each(['--help', '-h'])('accepts %s as help', (flag) => {
    const { ctx, out } = makeContext();
    expect(runCli([flag], ctx)).toBe(0);
    expect(out.join('')).toContain('Usage: factory');
  });

  it('health --json still emits valid JSON and exits 1 when unhealthy', () => {
    const { ctx, out } = makeContext({ FACTORY_LOG_LEVEL: 'nope' });
    expect(runCli(['health', '--json'], ctx)).toBe(1);
    const report = JSON.parse(out.join('')) as HealthReport;
    expect(report.healthy).toBe(false);
  });

  it('writes errors to stderr only, and reports to stdout only', () => {
    const ok = makeContext();
    runCli(['health'], ok.ctx);
    expect(ok.err).toEqual([]);

    const bad = makeContext();
    runCli(['nope'], bad.ctx);
    expect(bad.out).toEqual([]);
  });
});

