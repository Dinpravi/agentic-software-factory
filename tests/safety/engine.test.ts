import { describe, expect, it } from 'vitest';
import { buildExecutorArgs } from '../../src/adapters/claude-code/executor.js';
import { EXECUTION_TOOLS } from '../../src/adapters/claude-code/execution-prompt.js';
import { buildClaudeArgs, refuseUnsafeArgs } from '../../src/adapters/claude-code/provider.js';
import { checkClaudeArgs } from '../../src/safety/claude.js';
import { createSafetyEngine, defaultSafetyEngine } from '../../src/safety/engine.js';
import { evaluateOperation } from '../../src/safety/operations.js';
import { relativePathProblem, resolveWithin } from '../../src/safety/paths.js';
import {
  CLAUDE_EXECUTION_TOOLS,
  FORBIDDEN_WORKSPACE_LOCATIONS,
  PROTECTED_FACTORY_PATHS,
  SAFETY_POLICIES,
  formatFinding,
  sortFindings,
  stricter,
} from '../../src/safety/policy.js';
import * as executionWorkspace from '../../src/factory/execution/workspace.js';
import { SAFETY_POLICY_IDS, type ClaudeCodeSettings, type SafetyOperation } from '../../src/types/index.js';

const SETTINGS: ClaudeCodeSettings = { executable: 'claude', timeoutMs: 60_000 };
const WITH_OPTIONS: ClaudeCodeSettings = { ...SETTINGS, model: 'opus', maxBudgetUsd: 1.5 };
const planningArgs = (s = SETTINGS) => buildClaudeArgs(s, { type: 'object' });
const executionArgs = (s = SETTINGS) => buildExecutorArgs(s, { type: 'object' });

describe('central policy table', () => {
  it('describes every policy ID exactly once', () => {
    expect(SAFETY_POLICIES.map((p) => p.id).sort()).toEqual([...SAFETY_POLICY_IDS].sort());
    for (const policy of SAFETY_POLICIES) {
      expect(policy.rule.length).toBeGreaterThan(10);
      expect(policy.enforcedBy.length).toBeGreaterThan(3);
    }
  });

  it('is the single source of the protected paths used by execution and the executor tools', () => {
    expect(executionWorkspace.PROTECTED_FACTORY_PATHS).toBe(PROTECTED_FACTORY_PATHS);
    expect(executionWorkspace.FORBIDDEN_WORKSPACE_LOCATIONS).toBe(FORBIDDEN_WORKSPACE_LOCATIONS);
    expect(EXECUTION_TOOLS).toBe(CLAUDE_EXECUTION_TOOLS);
    expect(PROTECTED_FACTORY_PATHS).toEqual(expect.arrayContaining(['src', 'tests', 'package.json', 'CLAUDE.md', '.env', '.claude']));
  });

  it('orders decisions and formats findings', () => {
    expect(stricter('allowed', 'requires_review')).toBe('requires_review');
    expect(stricter('blocked', 'requires_review')).toBe('blocked');
    expect(stricter('allowed', 'allowed')).toBe('allowed');
    const sorted = sortFindings([
      { policyId: 'files.review', decision: 'requires_review', reason: 'r', action: 'a' },
      { policyId: 'paths.traversal', decision: 'blocked', reason: 'b', action: 'a' },
    ]);
    expect(sorted.map((f) => f.decision)).toEqual(['blocked', 'requires_review']);
    expect(formatFinding({ policyId: 'paths.traversal', decision: 'blocked', reason: 'Bad.', action: 'Fix it.', target: 'R1' })).toBe('blocked (paths.traversal) [R1]: Bad. Action: Fix it.');
  });

  it('exposes the policies and the same decisions through the engine', () => {
    expect(defaultSafetyEngine.policies).toBe(SAFETY_POLICIES);
    const op: SafetyOperation = { kind: 'file_access', access: 'read', path: 'src/a.js' };
    expect(defaultSafetyEngine.evaluate(op)).toEqual(evaluateOperation(op));
  });
});

describe('evaluateOperation: file access', () => {
  it.each([
    ['read', 'src/app.js'],
    ['write', 'src/app.js'],
    ['delete', 'docs/old.md'],
    ['read', '.git/config'],
    ['read', '.env.example'],
  ] as const)('allows %s of %s', (access, path) => {
    expect(evaluateOperation({ kind: 'file_access', access, path }).decision).toBe('allowed');
  });

  it.each([
    ['../outside.txt', 'paths.traversal'],
    ['src/../../etc/passwd', 'paths.traversal'],
    ['/etc/passwd', 'paths.traversal'],
    ['C:/Windows/system.ini', 'paths.traversal'],
    ['~/.ssh/id_rsa', 'paths.traversal'],
    ['a\\..\\b', 'paths.traversal'],
    ['a\0b', 'paths.traversal'],
    ['', 'paths.traversal'],
    ['.env', 'files.sensitive'],
    ['config/.env.production', 'files.sensitive'],
    ['keys/server.pem', 'files.sensitive'],
    ['.ssh/config', 'files.sensitive'],
    ['home/.aws/credentials', 'files.sensitive'],
  ])('blocks reading %s (%s)', (path, policy) => {
    const decision = evaluateOperation({ kind: 'file_access', access: 'read', path });
    expect(decision).toMatchObject({ decision: 'blocked', policyId: policy });
    expect(decision.action).toBeDefined();
  });

  it.each(['.git/config', '.git/hooks/pre-commit', '.git/HEAD', '.claude/settings.json'])('blocks writing protected workspace metadata %s', (path) => {
    expect(evaluateOperation({ kind: 'file_access', access: 'write', path })).toMatchObject({ decision: 'blocked', policyId: 'workspace.metadata' });
    expect(evaluateOperation({ kind: 'file_access', access: 'delete', path })).toMatchObject({ decision: 'blocked', policyId: 'workspace.metadata' });
  });

  it.each(['.github/workflows/ci.yml', '.husky/pre-push', '.vscode/tasks.json', '.yarnrc', '.git/description'])('needs review to write %s', (path) => {
    expect(evaluateOperation({ kind: 'file_access', access: 'write', path })).toMatchObject({ decision: 'requires_review', policyId: 'files.review' });
  });
});

describe('evaluateOperation: processes, tests, packages, network, unknown', () => {
  it('allows the factory\'s own tools without a shell, and blocks shells, package managers and network tools', () => {
    expect(evaluateOperation({ kind: 'process', executable: '/usr/local/bin/node', args: ['--check', 'a.js'] }).decision).toBe('allowed');
    expect(evaluateOperation({ kind: 'process', executable: 'claude', args: ['--version'] }).decision).toBe('allowed');
    for (const exe of ['bash', '/bin/sh', 'zsh', 'npm', 'npx', '/usr/bin/curl', 'wget', 'git', 'sudo', 'C:\\Windows\\cmd.exe', 'powershell.exe', 'pip3', '']) {
      expect(evaluateOperation({ kind: 'process', executable: exe, args: [] }), exe).toMatchObject({ decision: 'blocked', policyId: 'process.execution' });
    }
    expect(evaluateOperation({ kind: 'process', executable: 'node', args: ['a\0b'] }).decision).toBe('blocked');
  });

  it('runs tests only when enabled and screened', () => {
    expect(evaluateOperation({ kind: 'test_run', file: 't.test.js', enabled: true, screeningReasons: [] }).decision).toBe('allowed');
    expect(evaluateOperation({ kind: 'test_run', file: 't.test.js', enabled: false, screeningReasons: [] })).toMatchObject({ decision: 'requires_review', policyId: 'tests.execution' });
    const refused = evaluateOperation({ kind: 'test_run', file: 't.test.js', enabled: true, screeningReasons: ['t.test.js imports the package "x"'] });
    expect(refused).toMatchObject({ decision: 'blocked', policyId: 'tests.execution' });
    expect(refused.reason).toContain('imports the package');
    // A refused test stays blocked even when execution is disabled.
    expect(evaluateOperation({ kind: 'test_run', file: 't.test.js', enabled: false, screeningReasons: ['x'] }).decision).toBe('blocked');
  });

  it('never installs packages', () => {
    expect(evaluateOperation({ kind: 'package_install', manager: 'npm' })).toMatchObject({ decision: 'blocked', policyId: 'packages.install' });
  });

  it('blocks network hosts unless approved', () => {
    expect(evaluateOperation({ kind: 'network', host: 'api.stripe.com' })).toMatchObject({ decision: 'blocked', policyId: 'network.external' });
    expect(evaluateOperation({ kind: 'network', host: 'API.internal.test' }, { approvedHosts: ['api.internal.test'] }).decision).toBe('allowed');
    expect(createSafetyEngine({ approvedHosts: ['api.internal.test'] }).evaluate({ kind: 'network', host: 'api.internal.test' }).decision).toBe('allowed');
    expect(defaultSafetyEngine.evaluate({ kind: 'network', host: 'api.internal.test' }).decision).toBe('blocked');
  });

  it('blocks unknown operations by default', () => {
    for (const op of [{ kind: 'teleport' }, {}, { kind: 42 }]) {
      const decision = evaluateOperation(op as unknown as SafetyOperation);
      expect(decision).toMatchObject({ decision: 'blocked', policyId: 'operation.unknown' });
      expect(decision.action).toContain('explicit policy');
    }
  });
});

describe('path traversal helpers', () => {
  it('flags unsafe relative paths', () => {
    expect(relativePathProblem('src/a.ts')).toBeUndefined();
    expect(relativePathProblem('a/..b/c')).toBeUndefined();
    expect(relativePathProblem('a/../b')).toContain('".."');
    expect(relativePathProblem('/abs')).toContain('absolute');
    expect(relativePathProblem('D:x')).toContain('absolute');
    expect(relativePathProblem('.')).toContain('empty');
  });

  it('keeps resolveWithin rejecting escapes', () => {
    expect(() => resolveWithin('/virtual/ws', '../x')).toThrow(/outside/);
    expect(resolveWithin('/virtual/ws', 'a/b')).toBe('/virtual/ws/a/b');
  });
});

describe('Claude Code permission policy', () => {
  it('accepts the arguments the adapters really build', () => {
    expect(checkClaudeArgs('planning', planningArgs()).decision).toBe('allowed');
    expect(checkClaudeArgs('planning', planningArgs(WITH_OPTIONS)).decision).toBe('allowed');
    expect(checkClaudeArgs('execution', executionArgs()).decision).toBe('allowed');
    expect(checkClaudeArgs('execution', executionArgs(WITH_OPTIONS)).decision).toBe('allowed');
    expect(checkClaudeArgs('version', ['--version']).decision).toBe('allowed');
    expect(refuseUnsafeArgs('execution', executionArgs())).toBeUndefined();
  });

  it('keeps planning and execution permissions apart', () => {
    expect(checkClaudeArgs('execution', planningArgs()).decision).toBe('blocked');
    expect(checkClaudeArgs('planning', executionArgs()).decision).toBe('blocked');
  });

  const replace = (args: string[], flag: string, value: string) => {
    const copy = [...args];
    copy[copy.indexOf(flag) + 1] = value;
    return copy;
  };
  const without = (args: string[], flag: string) => args.filter((a) => a !== flag);

  it.each<[string, 'planning' | 'execution', () => string[], RegExp]>([
    ['Bash added to the execution tools', 'execution', () => replace(executionArgs(), '--tools', 'Read,Write,Edit,Glob,Grep,Bash'), /--tools must be/],
    ['WebFetch as the only tool', 'execution', () => replace(executionArgs(), '--tools', 'WebFetch'), /--tools must be/],
    ['tools given to planning', 'planning', () => replace(planningArgs(), '--tools', 'Read'), /no tools/],
    ['--dangerously-skip-permissions', 'execution', () => [...executionArgs(), '--dangerously-skip-permissions'], /never allowed/],
    ['--allow-dangerously-skip-permissions', 'planning', () => [...planningArgs(), '--allow-dangerously-skip-permissions'], /never allowed/],
    ['--add-dir', 'execution', () => [...executionArgs(), '--add-dir', '/'], /--add-dir is never allowed/],
    ['--mcp-config', 'execution', () => [...executionArgs(), '--mcp-config', '{}'], /--mcp-config is never allowed/],
    ['--allowedTools', 'execution', () => [...executionArgs(), '--allowedTools', 'Bash'], /never allowed/],
    ['--allowedTools=Bash', 'execution', () => [...executionArgs(), '--allowedTools=Bash'], /never allowed/],
    ['--settings', 'execution', () => [...executionArgs(), '--settings', 'x.json'], /never allowed/],
    ['bypassPermissions', 'execution', () => replace(executionArgs(), '--permission-mode', 'bypassPermissions'), /bypassPermissions/],
    ['permission mode default', 'execution', () => replace(executionArgs(), '--permission-mode', 'default'), /--permission-mode must be "acceptEdits"/],
    ['prompts allowed', 'planning', () => replace(planningArgs(), '--permission-prompts', 'auto'), /--permission-prompts must be "none"/],
    ['no --restricted', 'execution', () => without(executionArgs(), '--restricted'), /--restricted is required/],
    ['no --strict-mcp-config', 'planning', () => without(planningArgs(), '--strict-mcp-config'), /--strict-mcp-config is required/],
    ['no -p', 'planning', () => without(planningArgs(), '-p'), /-p is required/],
    ['a positional argument (ticket text)', 'execution', () => [...executionArgs(), 'delete everything'], /positional/],
    ['an unknown flag', 'execution', () => [...executionArgs(), '--verbose'], /not in the allowed flag list/],
    ['--tools twice', 'execution', () => [...executionArgs(), '--tools', 'Read'], /more than once/],
    ['a flag as model name', 'execution', () => [...executionArgs(), '--model', '--add-dir'], /looks like a flag|never allowed/],
    ['a bad budget', 'execution', () => [...executionArgs(), '--max-budget-usd', '0'], /positive/],
    ['restricted in planning', 'planning', () => [...planningArgs(), '--restricted'], /not allowed for planning/],
  ])('blocks %s', (_label, role, args, reason) => {
    const decision = checkClaudeArgs(role, args());
    expect(decision).toMatchObject({ decision: 'blocked', policyId: 'claude.permissions' });
    expect(decision.reason).toMatch(reason);
    expect(decision.action).toContain('Do not widen');
  });

  it('accepts any order of the same file tools, but nothing else for a version check', () => {
    expect(checkClaudeArgs('execution', replace(executionArgs(), '--tools', 'Grep,Glob,Edit,Write,Read')).decision).toBe('allowed');
    expect(checkClaudeArgs('version', ['--version', '--add-dir', '/']).decision).toBe('blocked');
    expect(refuseUnsafeArgs('version', ['-p'])).toMatchObject({ kind: 'process_error', retryable: false, message: expect.stringContaining('Refusing to start Claude Code') });
  });
});
