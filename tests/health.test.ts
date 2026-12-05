import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { FileSystemPort } from '../src/adapters/filesystem.js';
import { loadConfig } from '../src/factory/config.js';
import {
  SUPPORTED_NODE_ENGINES,
  checkNodeVersion,
  isSupportedNodeVersion,
  parseNodeVersion,
  formatHealthReport,
  runHealthCheck,
} from '../src/factory/health.js';
import pkg from '../package.json' with { type: 'json' };

const ROOT = path.resolve('/virtual/factory');

/** In-memory filesystem: the given directories exist; `readOnly` ones are not writable. */
function fakeFs(dirs: string[], readOnly: string[] = []): FileSystemPort {
  return {
    isDirectory: (p) => dirs.includes(p),
    isWritable: (p) => dirs.includes(p) && !readOnly.includes(p),
  };
}

const allDirs = ['src', 'workspace', 'tickets', 'runs'].map((d) => path.join(ROOT, d));
const okRuntime = { nodeVersion: '24.0.0' };

describe('Node.js version support', () => {
  it('matches engines.node in package.json exactly', () => {
    expect(SUPPORTED_NODE_ENGINES).toBe(pkg.engines.node);
  });

  it.each([
    '22.12.0', // lower bound of ^22.12.0
    '22.99.5',
    '24.0.0', // lower bound of ^24.0.0
    '24.15.0',
    '26.0.0', // lower bound of >=26.0.0
    '27.1.0',
    '30.0.0',
    'v24.1.0', // leading "v" as in `node --version`
    '24.1.0-nightly20260101', // prerelease suffix
  ])('accepts supported version %s', (v) => {
    expect(isSupportedNodeVersion(v)).toBe(true);
    expect(checkNodeVersion({ nodeVersion: v }).status).toBe('pass');
  });

  it.each([
    '18.19.0',
    '20.19.0',
    '22.11.9', // just below ^22.12.0
    '22.9.0', // numeric, not lexical, comparison ("9" > "12" as strings)
    '23.0.0', // odd release excluded by engines
    '23.11.0',
    '25.0.0', // odd release excluded by engines
    '25.9.9',
  ])('rejects unsupported version %s', (v) => {
    expect(isSupportedNodeVersion(v)).toBe(false);
    const result = checkNodeVersion({ nodeVersion: v });
    expect(result.status).toBe('fail');
    expect(result.message).toContain(SUPPORTED_NODE_ENGINES);
  });

  it.each(['', 'abc', '24', '24.1', '24.x.0', '24.1.0.1', ' '])(
    'rejects malformed version %j',
    (v) => {
      expect(parseNodeVersion(v)).toBeNull();
      expect(checkNodeVersion({ nodeVersion: v }).status).toBe('fail');
    },
  );
});

describe('runHealthCheck', () => {
  it('reports healthy when every check passes', () => {
    const report = runHealthCheck(loadConfig(ROOT, {}), {
      fs: fakeFs(allDirs),
      runtime: okRuntime,
    });
    expect(report.healthy).toBe(true);
    expect(report.checks.map((c) => c.name)).toEqual([
      'node-version',
      'configuration',
      'directory:source',
      'directory:workspace',
      'directory:tickets',
      'directory:runs',
      'workspace-isolation',
    ]);
    expect(report.checks.every((c) => c.status === 'pass')).toBe(true);
  });

  it('fails when a required directory is missing', () => {
    const report = runHealthCheck(loadConfig(ROOT, {}), {
      fs: fakeFs(allDirs.filter((d) => !d.endsWith('runs'))),
      runtime: okRuntime,
    });
    expect(report.healthy).toBe(false);
    expect(report.checks.find((c) => c.name === 'directory:runs')?.status).toBe('fail');
  });

  it('fails when a directory is not writable', () => {
    const report = runHealthCheck(loadConfig(ROOT, {}), {
      fs: fakeFs(allDirs, [path.join(ROOT, 'workspace')]),
      runtime: okRuntime,
    });
    expect(report.healthy).toBe(false);
    expect(report.checks.find((c) => c.name === 'directory:workspace')?.message).toMatch(
      /not writable/,
    );
  });

  it('does not require the source directory to be writable', () => {
    const report = runHealthCheck(loadConfig(ROOT, {}), {
      fs: fakeFs(allDirs, [path.join(ROOT, 'src')]),
      runtime: okRuntime,
    });
    expect(report.healthy).toBe(true);
  });

  it('fails when the Node.js version is unsupported (odd release)', () => {
    const report = runHealthCheck(loadConfig(ROOT, {}), {
      fs: fakeFs(allDirs),
      runtime: { nodeVersion: '23.5.0' },
    });
    expect(report.healthy).toBe(false);
  });

  it.each(['workspace', 'tickets', 'runs'])('fails when %s is missing', (dir) => {
    const report = runHealthCheck(loadConfig(ROOT, {}), {
      fs: fakeFs(allDirs.filter((d) => d !== path.join(ROOT, dir))),
      runtime: okRuntime,
    });
    expect(report.healthy).toBe(false);
    const failed = report.checks.filter((c) => c.status === 'fail').map((c) => c.name);
    expect(failed).toEqual([`directory:${dir}`]);
  });

  it.each(['tickets', 'runs'])('fails when %s is read-only', (dir) => {
    const report = runHealthCheck(loadConfig(ROOT, {}), {
      fs: fakeFs(allDirs, [path.join(ROOT, dir)]),
      runtime: okRuntime,
    });
    expect(report.checks.find((c) => c.name === `directory:${dir}`)?.status).toBe('fail');
  });

  it('fails when the source directory is missing', () => {
    const report = runHealthCheck(loadConfig(ROOT, {}), {
      fs: fakeFs(allDirs.filter((d) => !d.endsWith('src'))),
      runtime: okRuntime,
    });
    expect(report.checks.find((c) => c.name === 'directory:source')?.status).toBe('fail');
  });

  it('checks overridden directories at their configured location, not the defaults', () => {
    const external = {
      workspace: path.resolve('/external/ws'),
      tickets: path.resolve('/external/tickets'),
      runs: path.resolve('/external/runs'),
    };
    const config = loadConfig(ROOT, {
      FACTORY_WORKSPACE_DIR: external.workspace,
      FACTORY_TICKETS_DIR: external.tickets,
      FACTORY_RUNS_DIR: external.runs,
    });
    const report = runHealthCheck(config, {
      fs: fakeFs([path.join(ROOT, 'src'), ...Object.values(external)]),
      runtime: okRuntime,
    });
    expect(report.healthy).toBe(true);
    expect(report.checks.find((c) => c.name === 'directory:runs')?.message).toContain(
      external.runs,
    );
  });

  it('reports every failing check, not just the first', () => {
    const report = runHealthCheck(loadConfig(ROOT, {}), {
      fs: fakeFs([]),
      runtime: { nodeVersion: '20.0.0' },
    });
    expect(report.checks.filter((c) => c.status === 'fail').map((c) => c.name)).toEqual([
      'node-version',
      'directory:source',
      'directory:workspace',
      'directory:tickets',
      'directory:runs',
    ]);
  });

  it('still reports the Node.js check when configuration is invalid', () => {
    const report = runHealthCheck(loadConfig(ROOT, { FACTORY_LOG_LEVEL: 'x' }), {
      fs: fakeFs(allDirs),
      runtime: { nodeVersion: '25.0.0' },
    });
    expect(report.checks.map((c) => [c.name, c.status])).toEqual([
      ['node-version', 'fail'],
      ['configuration', 'fail'],
    ]);
  });

  it('reports invalid configuration and skips directory checks', () => {
    const report = runHealthCheck(loadConfig(ROOT, { FACTORY_LOG_LEVEL: 'loud' }), {
      fs: fakeFs(allDirs),
      runtime: okRuntime,
    });
    expect(report.healthy).toBe(false);
    const config = report.checks.find((c) => c.name === 'configuration');
    expect(config?.status).toBe('fail');
    expect(config?.message).toContain('FACTORY_LOG_LEVEL');
    expect(report.checks.some((c) => c.name.startsWith('directory:'))).toBe(false);
  });
});

describe('formatHealthReport', () => {
  it('renders a readable summary', () => {
    const text = formatHealthReport({
      healthy: false,
      checks: [
        { name: 'a', status: 'pass', message: 'fine' },
        { name: 'b', status: 'fail', message: 'broken' },
      ],
    });
    expect(text).toContain('[PASS] a: fine');
    expect(text).toContain('[FAIL] b: broken');
    expect(text).toContain('NOT ready');
  });

  it('reports readiness when healthy', () => {
    const text = formatHealthReport({
      healthy: true,
      checks: [{ name: 'a', status: 'pass', message: 'fine' }],
    });
    expect(text).toContain('Factory environment is ready.');
    expect(text).not.toContain('[FAIL]');
  });
});
