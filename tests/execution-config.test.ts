import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CLAUDE_EXECUTION_TIMEOUT_MS,
  EXECUTION_ENV_KEYS,
  MAX_CLAUDE_EXECUTION_TIMEOUT_MS,
  loadExecutionConfig,
} from '../src/factory/config.js';

const ROOT = path.resolve('/virtual/factory');

function issuesFor(env: Record<string, string>) {
  const result = loadExecutionConfig(ROOT, env);
  return result.ok ? [] : result.issues.map((i) => i.key);
}

describe('loadExecutionConfig', () => {
  it('defaults to the claude executable on PATH with a 30 minute timeout and no budget', () => {
    expect(loadExecutionConfig(ROOT, {})).toEqual({ ok: true, config: { claude: { executable: 'claude', timeoutMs: DEFAULT_CLAUDE_EXECUTION_TIMEOUT_MS } } });
    expect(DEFAULT_CLAUDE_EXECUTION_TIMEOUT_MS).toBe(30 * 60 * 1000);
    expect(MAX_CLAUDE_EXECUTION_TIMEOUT_MS).toBe(4 * 60 * 60 * 1000);
  });

  it('shares the executable and model with planning but has its own timeout and budget', () => {
    const result = loadExecutionConfig(ROOT, {
      FACTORY_CLAUDE_EXECUTABLE: 'bin/claude',
      FACTORY_CLAUDE_MODEL: 'sonnet',
      FACTORY_CLAUDE_TIMEOUT_MS: '1000', // planning only: ignored here
      FACTORY_CLAUDE_MAX_BUDGET_USD: '0.10', // planning only: ignored here
      FACTORY_CLAUDE_EXECUTION_TIMEOUT_MS: '3600000',
      FACTORY_CLAUDE_EXECUTION_MAX_BUDGET_USD: '5',
    });
    expect(result).toEqual({
      ok: true,
      config: { claude: { executable: path.join(ROOT, 'bin', 'claude'), timeoutMs: 3_600_000, model: 'sonnet', maxBudgetUsd: 5 } },
    });
    expect(EXECUTION_ENV_KEYS).toEqual({
      claudeTimeoutMs: 'FACTORY_CLAUDE_EXECUTION_TIMEOUT_MS',
      claudeMaxBudgetUsd: 'FACTORY_CLAUDE_EXECUTION_MAX_BUDGET_USD',
    });
  });

  it.each([
    [{ FACTORY_CLAUDE_EXECUTION_TIMEOUT_MS: 'soon' }, 'FACTORY_CLAUDE_EXECUTION_TIMEOUT_MS'],
    [{ FACTORY_CLAUDE_EXECUTION_TIMEOUT_MS: String(MAX_CLAUDE_EXECUTION_TIMEOUT_MS + 1) }, 'FACTORY_CLAUDE_EXECUTION_TIMEOUT_MS'],
    [{ FACTORY_CLAUDE_EXECUTION_TIMEOUT_MS: '10' }, 'FACTORY_CLAUDE_EXECUTION_TIMEOUT_MS'],
    [{ FACTORY_CLAUDE_EXECUTION_MAX_BUDGET_USD: '-1' }, 'FACTORY_CLAUDE_EXECUTION_MAX_BUDGET_USD'],
    [{ FACTORY_CLAUDE_EXECUTION_MAX_BUDGET_USD: 'lots' }, 'FACTORY_CLAUDE_EXECUTION_MAX_BUDGET_USD'],
    [{ FACTORY_CLAUDE_MODEL: 'opus; rm -rf' }, 'FACTORY_CLAUDE_MODEL'],
    [{ FACTORY_CLAUDE_EXECUTABLE: 'cla\u0000ude' }, 'FACTORY_CLAUDE_EXECUTABLE'],
  ])('rejects %o', (env, key) => {
    expect(issuesFor(env)).toEqual([key]);
  });
});
