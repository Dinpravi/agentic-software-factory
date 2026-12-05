import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CLAUDE_TIMEOUT_MS, loadPlannerConfig } from '../src/factory/config.js';

const ROOT = path.resolve('/virtual/factory');

function issuesFor(env: Record<string, string>) {
  const result = loadPlannerConfig(ROOT, env);
  return result.ok ? [] : result.issues.map((i) => i.key);
}

describe('loadPlannerConfig', () => {
  it('defaults to the rule-based provider and the claude executable on PATH', () => {
    expect(loadPlannerConfig(ROOT, {})).toEqual({
      ok: true,
      config: { provider: 'rule-based', claude: { executable: 'claude', timeoutMs: DEFAULT_CLAUDE_TIMEOUT_MS } },
    });
    expect(DEFAULT_CLAUDE_TIMEOUT_MS).toBe(300_000);
  });

  it('reads every setting', () => {
    const result = loadPlannerConfig(ROOT, {
      FACTORY_PLANNER_PROVIDER: 'claude',
      FACTORY_CLAUDE_EXECUTABLE: '/opt/claude/bin/claude',
      FACTORY_CLAUDE_TIMEOUT_MS: '90000',
      FACTORY_CLAUDE_MODEL: 'opus',
      FACTORY_CLAUDE_MAX_BUDGET_USD: '0.75',
    });
    expect(result).toEqual({
      ok: true,
      config: { provider: 'claude', claude: { executable: '/opt/claude/bin/claude', timeoutMs: 90_000, model: 'opus', maxBudgetUsd: 0.75 } },
    });
  });

  it('resolves a relative executable path against the project root, but keeps bare names for PATH lookup', () => {
    const relative = loadPlannerConfig(ROOT, { FACTORY_CLAUDE_EXECUTABLE: './tools/claude' });
    expect(relative.ok && relative.config.claude.executable).toBe(path.join(ROOT, 'tools', 'claude'));
    const bare = loadPlannerConfig(ROOT, { FACTORY_CLAUDE_EXECUTABLE: 'claude-beta' });
    expect(bare.ok && bare.config.claude.executable).toBe('claude-beta');
  });

  it.each([
    ['FACTORY_PLANNER_PROVIDER', 'gpt'],
    ['FACTORY_PLANNER_PROVIDER', '  '],
    ['FACTORY_CLAUDE_EXECUTABLE', ''],
    ['FACTORY_CLAUDE_EXECUTABLE', 'cla\0ude'],
    ['FACTORY_CLAUDE_TIMEOUT_MS', '999'],
    ['FACTORY_CLAUDE_TIMEOUT_MS', '3600001'],
    ['FACTORY_CLAUDE_TIMEOUT_MS', '1e5'],
    ['FACTORY_CLAUDE_TIMEOUT_MS', '30s'],
    ['FACTORY_CLAUDE_MODEL', '--dangerously-skip-permissions'],
    ['FACTORY_CLAUDE_MODEL', 'opus; rm -rf /'],
    ['FACTORY_CLAUDE_MAX_BUDGET_USD', '0'],
    ['FACTORY_CLAUDE_MAX_BUDGET_USD', '-1'],
    ['FACTORY_CLAUDE_MAX_BUDGET_USD', 'lots'],
    ['FACTORY_CLAUDE_MAX_BUDGET_USD', '5000'],
  ])('rejects %s=%j', (key, value) => {
    expect(issuesFor({ [key]: value })).toEqual([key]);
  });

  it('reports every problem at once', () => {
    expect(issuesFor({ FACTORY_PLANNER_PROVIDER: 'x', FACTORY_CLAUDE_TIMEOUT_MS: 'y' })).toEqual([
      'FACTORY_PLANNER_PROVIDER',
      'FACTORY_CLAUDE_TIMEOUT_MS',
    ]);
  });
});
