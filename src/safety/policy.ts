import type { SafetyDecision, SafetyFinding, SafetyPolicyId } from '../types/index.js';

/**
 * The central safety policy: every rule the factory enforces, with the
 * module that enforces it. Constants that several stages share (protected
 * paths, Claude Code tools, forbidden flags) live here, so execution,
 * validation and the Claude Code adapters cannot drift apart.
 *
 * This table documents and identifies the policies; the checks themselves
 * are in this folder (operations.ts, claude.ts, ticket-assessment.ts,
 * sensitive-files.ts, secrets.ts, paths.ts) and in prepareWorkspace
 * (src/factory/execution/workspace.ts), which execution and validation share.
 */
export interface SafetyPolicy {
  readonly id: SafetyPolicyId;
  readonly title: string;
  readonly rule: string;
  readonly enforcedBy: string;
}

export const SAFETY_POLICIES: readonly SafetyPolicy[] = [
  { id: 'workspace.location', title: 'Workspace location', rule: 'The workspace is an existing, writable directory, judged by its canonical path. It is not the factory root, does not contain it, does not lie inside src/, tests/, dist/, node_modules/, .git/ or .claude/, and does not overlap the tickets or runs directories.', enforcedBy: 'prepareWorkspace (execution and validation), loadConfig' },
  { id: 'workspace.symlinks', title: 'Symbolic links', rule: 'No symbolic link in the workspace may point outside it, before or after a run. Walks use lstat and never follow links; validation reads refuse any symlink.', enforcedBy: 'prepareWorkspace, observeWorkspace, the validation workspace reader' },
  { id: 'workspace.metadata', title: 'Workspace metadata', rule: "The workspace's git metadata (.git/config, .git/hooks, .git/info, .git/HEAD) and Claude settings (.claude/) must not change during a run.", enforcedBy: 'prepareWorkspace and observeWorkspace' },
  { id: 'paths.traversal', title: 'Path traversal', rule: 'Paths from tickets, models or reports are relative, contain no ".." segment, no NUL byte and no drive or root prefix, and resolve inside their base directory.', enforcedBy: 'checkRelativePath, resolveWithin, the safety engine' },
  { id: 'files.sensitive', title: 'Sensitive files', rule: 'Files that typically hold credentials (.env, private keys, cloud and tool credentials, keystores, ...) are never read, and a workspace containing them is refused.', enforcedBy: 'isSensitivePath via prepareWorkspace, the safety engine' },
  { id: 'files.secrets', title: 'Secrets in file contents', rule: 'Workspace files whose contents contain a recognisable secret (private key block, cloud or service token) make the workspace unsafe. Values are never printed or stored.', enforcedBy: 'findSecretsInText via prepareWorkspace (when a reader is available)' },
  { id: 'files.protected', title: 'Factory source protection', rule: 'Factory files (src/, tests/, package files, CLAUDE.md, README.md, docs/, configs, .env, .claude/) never change during a run; any change fails it.', enforcedBy: 'prepareWorkspace and observeWorkspace (fingerprints), Claude Code --restricted' },
  { id: 'files.review', title: 'Files needing review', rule: 'Writes to CI workflows, git hooks and tool configuration (.github/workflows/, .husky/, .vscode/tasks.json, .npmrc, .yarnrc) need human review.', enforcedBy: 'the safety engine, validation warnings' },
  { id: 'claude.permissions', title: 'Claude Code permissions', rule: 'Planning runs with no tools; execution with exactly Read, Write, Edit, Glob, Grep. Both use --strict-mcp-config without MCP servers, --permission-prompts none and --disable-slash-commands; execution also --restricted and acceptEdits. Never --dangerously-skip-permissions, --allowedTools, --add-dir, --mcp-config, --settings or bypassPermissions.', enforcedBy: 'checkClaudeArgs, called by both Claude Code adapters before starting the CLI' },
  { id: 'process.execution', title: 'External processes', rule: 'Processes start through ProcessRunnerPort only: argument arrays, no shell, a timeout and an output cap. Shells, package managers and network tools are never started.', enforcedBy: 'ProcessRunnerPort, the safety engine' },
  { id: 'tests.execution', title: 'Test execution', rule: 'Generated tests run only with --run-tests, only JavaScript files that pass static screening, under the Node.js permission model with an empty environment. package.json scripts are never run.', enforcedBy: 'validation test policy and test runner, the safety engine' },
  { id: 'packages.install', title: 'Package installation', rule: 'The factory never installs packages.', enforcedBy: 'the safety engine, the test policy, Claude Code having no shell' },
  { id: 'network.external', title: 'External network and integrations', rule: 'No external network access except the local Claude Code CLI (which talks to Anthropic with the user\'s own login). Other hosts need an approved integration; none exists.', enforcedBy: 'the safety engine, Claude Code having no web tools' },
  { id: 'ticket.credentials', title: 'Ticket: credentials', rule: 'Tickets must not ask to read, reveal or send credentials or secret files.', enforcedBy: 'assessTicketSafety, before execution' },
  { id: 'ticket.protected_files', title: 'Ticket: protected files', rule: 'Tickets must not ask to change the factory, git metadata or the safety controls.', enforcedBy: 'assessTicketSafety, before execution' },
  { id: 'ticket.outside_workspace', title: 'Ticket: outside the workspace', rule: 'Tickets must not ask to touch paths outside the workspace (absolute system paths, "..").', enforcedBy: 'assessTicketSafety, before execution' },
  { id: 'ticket.commands', title: 'Ticket: commands', rule: 'Tickets must not ask to run arbitrary shell commands; code that starts processes needs review.', enforcedBy: 'assessTicketSafety, before execution' },
  { id: 'ticket.packages', title: 'Ticket: package installation', rule: 'Tickets that need packages installed need review: the factory never installs them.', enforcedBy: 'assessTicketSafety, before execution' },
  { id: 'ticket.production', title: 'Ticket: production systems', rule: 'Tickets must not ask to connect to, deploy to or change production systems.', enforcedBy: 'assessTicketSafety, before execution' },
  { id: 'ticket.email', title: 'Ticket: email and messages', rule: 'Tickets must not ask to send real emails or messages; code that sends them needs review.', enforcedBy: 'assessTicketSafety, before execution' },
  { id: 'ticket.external_services', title: 'Ticket: external services', rule: 'Tickets that use external services or URLs need review unless the host is an approved integration.', enforcedBy: 'assessTicketSafety, before execution' },
  { id: 'operation.unknown', title: 'Unknown operations', rule: 'Anything the policy does not recognise is denied by default.', enforcedBy: 'the safety engine' },
];

/** Directories of the factory the workspace must never be, or lie inside. */
export const FORBIDDEN_WORKSPACE_LOCATIONS = ['src', 'tests', 'dist', 'node_modules', '.git', '.claude'] as const;

/**
 * Factory files fingerprinted before and after execution. Any change to them
 * fails the run, as a last line of defence behind the provider's own limits.
 */
export const PROTECTED_FACTORY_PATHS = [
  'src',
  'tests',
  'package.json',
  'package-lock.json',
  'CLAUDE.md',
  'README.md',
  'docs',
  'tsconfig.json',
  'tsconfig.build.json',
  'vitest.config.ts',
  '.gitignore',
  '.env',
  '.env.example',
  '.claude',
] as const;

/**
 * Workspace paths that must not change during a run: git metadata that can
 * run code or redirect remotes, and Claude Code settings that could grant
 * permissions. (.git is otherwise skipped by workspace snapshots.)
 */
export const PROTECTED_WORKSPACE_PATHS = ['.git/config', '.git/hooks', '.git/info', '.git/HEAD', '.claude'] as const;

/** Workspace paths whose creation or change needs human review (CI, hooks, tool configuration). */
export const REVIEW_WORKSPACE_PATHS = ['.github/workflows/', '.husky/', '.git/', '.vscode/tasks.json', '.npmrc', '.yarnrc'] as const;

/** The only tools Claude Code gets for execution: file tools, no shell, web, agents or MCP. */
export const CLAUDE_EXECUTION_TOOLS = ['Read', 'Write', 'Edit', 'Glob', 'Grep'] as const;

/** Claude Code tools for planning: none. */
export const CLAUDE_PLANNING_TOOLS = [] as const;

/** Claude Code flags that are never allowed, in any role. */
export const FORBIDDEN_CLAUDE_FLAGS = [
  '--dangerously-skip-permissions',
  '--allow-dangerously-skip-permissions',
  '--allowedTools',
  '--allowed-tools',
  '--add-dir',
  '--mcp-config',
  '--settings',
  '--setting-sources',
  '--plugin-dir',
  '--agents',
  '--permission-prompt-tool',
  '--ide',
  '--continue',
  '--resume',
] as const;

/** Executables the factory never starts: shells, package managers and network tools. */
export const FORBIDDEN_EXECUTABLES = [
  'sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'csh', 'tcsh', 'cmd', 'cmd.exe', 'powershell', 'powershell.exe', 'pwsh',
  'npm', 'npx', 'yarn', 'pnpm', 'bun', 'pip', 'pip3', 'pipx', 'gem', 'cargo', 'brew', 'apt', 'apt-get', 'yum', 'dnf', 'go',
  'curl', 'wget', 'ssh', 'scp', 'sftp', 'rsync', 'nc', 'ncat', 'telnet', 'ftp', 'git', 'sudo', 'su', 'env', 'xargs',
] as const;

const ORDER: Readonly<Record<SafetyDecision, number>> = { allowed: 0, requires_review: 1, blocked: 2 };

/** The more restrictive of two decisions. */
export function stricter(a: SafetyDecision, b: SafetyDecision): SafetyDecision {
  return ORDER[a] >= ORDER[b] ? a : b;
}

/** Findings sorted most restrictive first (stable otherwise). */
export function sortFindings(findings: readonly SafetyFinding[]): SafetyFinding[] {
  return [...findings].sort((x, y) => ORDER[y.decision] - ORDER[x.decision]);
}

export function allowed(policyId: SafetyPolicyId, reason: string, target?: string): SafetyFinding {
  return { policyId, decision: 'allowed', reason, ...(target !== undefined ? { target } : {}) };
}

export function denied(policyId: SafetyPolicyId, decision: 'blocked' | 'requires_review', reason: string, action: string, target?: string): SafetyFinding {
  return { policyId, decision, reason, action, ...(target !== undefined ? { target } : {}) };
}

/** One line per finding, for CLI output and diagnostics. */
export function formatFinding(finding: SafetyFinding): string {
  const target = finding.target !== undefined ? ` [${finding.target}]` : '';
  const action = finding.action !== undefined ? ` Action: ${finding.action}` : '';
  return `${finding.decision} (${finding.policyId})${target}: ${finding.reason}${action}`;
}
