import type { SafetyFinding, SafetyOperation } from '../types/index.js';
import { checkClaudeArgs } from './claude.js';
import { relativePathProblem } from './paths.js';
import { FORBIDDEN_EXECUTABLES, PROTECTED_WORKSPACE_PATHS, REVIEW_WORKSPACE_PATHS, allowed, denied } from './policy.js';
import { isSensitivePath } from './sensitive-files.js';

export interface OperationPolicyOptions {
  /**
   * Hosts of approved external integrations. None exist today: the factory
   * has no external integration besides the local Claude Code CLI.
   */
  readonly approvedHosts?: readonly string[];
}

function lastSegment(executable: string): string {
  const parts = executable.split(/[\\/]/);
  return (parts[parts.length - 1] ?? '').toLowerCase();
}

function isUnder(rel: string, protectedPath: string): boolean {
  const p = protectedPath.replace(/\/$/, '');
  return rel === p || rel.startsWith(`${p}/`);
}

/**
 * Decides whether an operation is allowed, needs human review, or is
 * blocked. Pure: it never touches the file system or the network.
 * Anything it does not recognise is blocked (deny by default).
 */
export function evaluateOperation(operation: SafetyOperation, options: OperationPolicyOptions = {}): SafetyFinding {
  const op = operation as SafetyOperation | { readonly kind?: unknown };
  switch (op.kind) {
    case 'file_access': {
      const { access, path: rel } = op as Extract<SafetyOperation, { kind: 'file_access' }>;
      const target = `${access} ${rel}`;
      const traversal = relativePathProblem(rel);
      if (traversal !== undefined) {
        return denied('paths.traversal', 'blocked', `Refused: ${traversal}; file access is limited to paths inside the workspace.`, 'Use a path relative to the workspace, without "..".', target);
      }
      if (isSensitivePath(rel)) {
        return denied('files.sensitive', 'blocked', `Refused: ${rel} looks like a credential or secret file.`, 'Keep credential files out of the workspace; the factory never reads or writes them.', target);
      }
      if (access !== 'read' && PROTECTED_WORKSPACE_PATHS.some((p) => isUnder(rel, p))) {
        return denied('workspace.metadata', 'blocked', `Refused: ${rel} is git metadata or Claude Code configuration, which must not change.`, 'Change git configuration and hooks yourself, outside the factory.', target);
      }
      if (access !== 'read' && REVIEW_WORKSPACE_PATHS.some((p) => isUnder(rel, p))) {
        return denied('files.review', 'requires_review', `${rel} is CI, git hook or tool configuration, which can run code or change installs.`, 'Have a person review the change before it is used.', target);
      }
      return allowed('paths.traversal', `${access} of ${rel} inside the workspace is allowed.`, target);
    }
    case 'claude_invocation': {
      const { role, args } = op as Extract<SafetyOperation, { kind: 'claude_invocation' }>;
      return checkClaudeArgs(role, args);
    }
    case 'process': {
      const { executable, args } = op as Extract<SafetyOperation, { kind: 'process' }>;
      const name = lastSegment(executable).replace(/\.exe$/, '');
      if (executable.trim() === '' || (FORBIDDEN_EXECUTABLES as readonly string[]).includes(name) || (FORBIDDEN_EXECUTABLES as readonly string[]).includes(`${name}.exe`)) {
        return denied('process.execution', 'blocked', `Refused to start "${name || executable}": shells, package managers and network tools are never started.`, 'Run such commands yourself, outside the factory.', executable);
      }
      if (args.some((a) => a.includes('\0'))) {
        return denied('process.execution', 'blocked', 'Refused: an argument contains a NUL byte.', 'Pass plain arguments.', executable);
      }
      return allowed('process.execution', `${name} may run without a shell, with a timeout and an output cap.`, executable);
    }
    case 'test_run': {
      const { file, enabled, screeningReasons } = op as Extract<SafetyOperation, { kind: 'test_run' }>;
      if (screeningReasons.length > 0) {
        return denied('tests.execution', 'blocked', `The test policy refused it: ${screeningReasons.slice(0, 3).join('; ')}.`, 'Rewrite the test to use only relative imports and allowed Node.js built-ins, or run it yourself in an isolated environment.', file);
      }
      if (!enabled) {
        return denied('tests.execution', 'requires_review', 'Generated test code is untrusted and test execution was not enabled.', 'Review the tests, then validate again with --run-tests.', file);
      }
      return allowed('tests.execution', 'The test passed static screening and runs under the Node.js permission model.', file);
    }
    case 'package_install': {
      const { manager } = op as Extract<SafetyOperation, { kind: 'package_install' }>;
      return denied('packages.install', 'blocked', 'The factory never installs packages.', 'Install dependencies yourself, after reviewing them, before running the factory.', manager);
    }
    case 'network': {
      const { host } = op as Extract<SafetyOperation, { kind: 'network' }>;
      const approved = (options.approvedHosts ?? []).map((h) => h.toLowerCase());
      if (approved.includes(host.toLowerCase())) return allowed('network.external', `${host} is an approved integration.`, host);
      return denied('network.external', 'blocked', `${host} is not an approved integration; the factory makes no external network connections besides the local Claude Code CLI.`, 'Remove the network requirement, or add an approved integration first (none exists today).', host);
    }
    default:
      return denied('operation.unknown', 'blocked', `Unknown operation "${String(op.kind)}": operations the policy does not recognise are denied by default.`, 'Add an explicit policy for the operation before the factory performs it.');
  }
}
