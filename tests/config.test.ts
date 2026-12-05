import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/factory/config.js';

const ROOT = path.resolve('/virtual/factory');

describe('loadConfig', () => {
  it('uses project-relative defaults when no environment is set', () => {
    const result = loadConfig(ROOT, {});
    expect(result).toEqual({
      ok: true,
      config: {
        rootDir: ROOT,
        sourceDir: path.join(ROOT, 'src'),
        workspaceDir: path.join(ROOT, 'workspace'),
        ticketsDir: path.join(ROOT, 'tickets'),
        runsDir: path.join(ROOT, 'runs'),
        logLevel: 'info',
      },
    });
  });

  it('honours overrides, resolving relative paths against the root', () => {
    const result = loadConfig(ROOT, {
      FACTORY_WORKSPACE_DIR: '/elsewhere/ws',
      FACTORY_RUNS_DIR: 'out/runs',
      FACTORY_LOG_LEVEL: 'DEBUG',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config.workspaceDir).toBe(path.resolve('/elsewhere/ws'));
    expect(result.config.runsDir).toBe(path.join(ROOT, 'out/runs'));
    expect(result.config.logLevel).toBe('debug');
  });

  it('rejects an unknown log level', () => {
    const result = loadConfig(ROOT, { FACTORY_LOG_LEVEL: 'verbose' });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues[0]?.key).toBe('FACTORY_LOG_LEVEL');
  });

  it('rejects an empty directory override', () => {
    const result = loadConfig(ROOT, { FACTORY_TICKETS_DIR: '  ' });
    expect(result.ok).toBe(false);
  });

  it('rejects a workspace inside the factory source', () => {
    const result = loadConfig(ROOT, { FACTORY_WORKSPACE_DIR: 'src/workspace' });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues[0]?.message).toMatch(/factory source/);
  });

  it('rejects a workspace that is the project root, with the root reason', () => {
    const result = loadConfig(ROOT, { FACTORY_WORKSPACE_DIR: '.' });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues).toEqual([
      { key: 'FACTORY_WORKSPACE_DIR', message: expect.stringMatching(/project root/) },
    ]);
  });

  it('rejects a runs directory that escapes upward to an ancestor of the root', () => {
    const result = loadConfig(ROOT, { FACTORY_RUNS_DIR: '../..' });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues[0]?.message).toMatch(/project root or one of its ancestors/);
  });

  it('trims whitespace around directory overrides and the log level', () => {
    const result = loadConfig(ROOT, {
      FACTORY_TICKETS_DIR: '  inbox  ',
      FACTORY_LOG_LEVEL: '  Warn ',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config.ticketsDir).toBe(path.join(ROOT, 'inbox'));
    expect(result.config.logLevel).toBe('warn');
  });

  it('rejects an empty log level', () => {
    expect(loadConfig(ROOT, { FACTORY_LOG_LEVEL: '' }).ok).toBe(false);
  });

  it.each(['FACTORY_TICKETS_DIR', 'FACTORY_RUNS_DIR'])(
    'rejects %s inside the factory source',
    (key) => {
      const result = loadConfig(ROOT, { [key]: 'src/data' });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.issues).toEqual([expect.objectContaining({ key })]);
    },
  );

  it('rejects a runtime directory equal to the source directory', () => {
    const result = loadConfig(ROOT, { FACTORY_RUNS_DIR: 'src' });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues[0]?.message).toMatch(/factory source/);
  });

  it('rejects a source-escaping path written with .. segments', () => {
    expect(loadConfig(ROOT, { FACTORY_WORKSPACE_DIR: 'workspace/../src/x' }).ok).toBe(false);
  });

  it('accepts a sibling directory whose name merely starts with "src"', () => {
    const result = loadConfig(ROOT, { FACTORY_WORKSPACE_DIR: 'src-workspace' });
    expect(result.ok).toBe(true);
  });

  it('accepts runtime directories outside the project root', () => {
    expect(loadConfig(ROOT, { FACTORY_WORKSPACE_DIR: '/tmp/factory-ws' }).ok).toBe(true);
  });

  it('reports every issue at once', () => {
    const result = loadConfig(ROOT, {
      FACTORY_WORKSPACE_DIR: 'src',
      FACTORY_TICKETS_DIR: '',
      FACTORY_RUNS_DIR: '/',
      FACTORY_LOG_LEVEL: 'trace',
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.map((i) => i.key).sort()).toEqual([
      'FACTORY_LOG_LEVEL',
      'FACTORY_RUNS_DIR',
      'FACTORY_TICKETS_DIR',
      'FACTORY_WORKSPACE_DIR',
    ]);
  });

  it('ignores unrelated environment variables', () => {
    expect(loadConfig(ROOT, { HOME: '/home/x', PATH: '/bin', API_TOKEN: 'secret' }).ok).toBe(
      true,
    );
  });

  it('normalises a relative root directory to an absolute path', () => {
    const result = loadConfig('relative/root', {});
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(path.isAbsolute(result.config.rootDir)).toBe(true);
  });
});
