import type { ClaudeRole, SafetyFinding } from '../types/index.js';
import { CLAUDE_EXECUTION_TOOLS, CLAUDE_PLANNING_TOOLS, FORBIDDEN_CLAUDE_FLAGS, allowed, denied } from './policy.js';

/**
 * The Claude Code permission policy, checked on the exact argument list
 * before the CLI is started. It is an allowlist: every flag must be known,
 * and the tool set and permission mode must match the role exactly.
 *
 * - version:   exactly `--version`.
 * - planning:  `--tools ""` (no tools), `--permission-mode dontAsk`.
 * - execution: `--tools Read,Write,Edit,Glob,Grep`, `--permission-mode acceptEdits`, `--restricted`.
 * - both:      `-p`, `--strict-mcp-config` (with no `--mcp-config`),
 *              `--permission-prompts none`, `--disable-slash-commands`; never a
 *              forbidden flag (--dangerously-skip-permissions, --allowedTools,
 *              --add-dir, --mcp-config, --settings, ...), never
 *              bypassPermissions, and no positional arguments (ticket and
 *              plan text go on stdin, never in arguments).
 */

/** Flags that take a value, and the roles that may use them. */
const VALUE_FLAGS: Readonly<Record<string, readonly ClaudeRole[]>> = {
  '--output-format': ['planning', 'execution'],
  '--json-schema': ['planning', 'execution'],
  '--system-prompt': ['planning'],
  '--append-system-prompt': ['execution'],
  '--tools': ['planning', 'execution'],
  '--permission-mode': ['planning', 'execution'],
  '--permission-prompts': ['planning', 'execution'],
  '--model': ['planning', 'execution'],
  '--max-budget-usd': ['planning', 'execution'],
};

/** Switches (no value), and the roles that may use them. */
const SWITCHES: Readonly<Record<string, readonly ClaudeRole[]>> = {
  '-p': ['planning', 'execution'],
  '--restricted': ['execution'],
  '--strict-mcp-config': ['planning', 'execution'],
  '--disable-slash-commands': ['planning', 'execution'],
  '--no-session-persistence': ['planning', 'execution'],
};

const REQUIRED_SWITCHES: Readonly<Record<'planning' | 'execution', readonly string[]>> = {
  planning: ['-p', '--strict-mcp-config', '--disable-slash-commands'],
  execution: ['-p', '--strict-mcp-config', '--disable-slash-commands', '--restricted'],
};

const REQUIRED_VALUES: Readonly<Record<'planning' | 'execution', Readonly<Record<string, string>>>> = {
  planning: { '--permission-mode': 'dontAsk', '--permission-prompts': 'none', '--tools': CLAUDE_PLANNING_TOOLS.join(',') },
  execution: { '--permission-mode': 'acceptEdits', '--permission-prompts': 'none', '--tools': CLAUDE_EXECUTION_TOOLS.join(',') },
};

const ACTION = 'Do not widen Claude Code permissions. If a plan needs more than the policy allows, Claude must report the step as blocked.';

function sameToolSet(value: string, expected: string): boolean {
  const norm = (s: string) => s.split(',').map((t) => t.trim()).filter((t) => t !== '').sort().join(',');
  return norm(value) === norm(expected);
}

/** Checks a Claude Code argument list for `role`. Returns an "allowed" or "blocked" finding. */
export function checkClaudeArgs(role: ClaudeRole, args: readonly string[]): SafetyFinding {
  const block = (reason: string) => denied('claude.permissions', 'blocked', `Claude Code ${role} arguments break the permission policy: ${reason}.`, ACTION, `claude ${role}`);

  if (role === 'version') {
    return args.length === 1 && args[0] === '--version' ? allowed('claude.permissions', 'Version check only.', 'claude version') : block('a version check takes exactly "--version"');
  }

  const values = new Map<string, string>();
  const switches = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const raw = args[i] ?? '';
    const eq = raw.startsWith('--') ? raw.indexOf('=') : -1;
    const flag = eq > 0 ? raw.slice(0, eq) : raw;
    if ((FORBIDDEN_CLAUDE_FLAGS as readonly string[]).includes(flag)) return block(`${flag} is never allowed`);
    if (/dangerously/i.test(flag)) return block(`${flag} is never allowed`);
    if (!flag.startsWith('-')) return block('positional arguments are not allowed (ticket and plan text must go on stdin)');
    const valueRoles = VALUE_FLAGS[flag];
    const switchRoles = SWITCHES[flag];
    if (valueRoles !== undefined) {
      if (!valueRoles.includes(role)) return block(`${flag} is not allowed for ${role}`);
      const value = eq > 0 ? raw.slice(eq + 1) : args[++i];
      if (value === undefined) return block(`${flag} needs a value`);
      if (values.has(flag)) return block(`${flag} is given more than once`);
      if (flag !== '--tools' && value.startsWith('-') && flag !== '--json-schema') return block(`the value of ${flag} looks like a flag`);
      values.set(flag, value);
    } else if (switchRoles !== undefined) {
      if (!switchRoles.includes(role)) return block(`${flag} is not allowed for ${role}`);
      if (eq > 0) return block(`${flag} takes no value`);
      switches.add(flag);
    } else {
      return block(`${flag} is not in the allowed flag list`);
    }
  }

  if (/bypassPermissions/i.test(values.get('--permission-mode') ?? '')) return block('bypassPermissions is never allowed');
  for (const required of REQUIRED_SWITCHES[role]) {
    if (!switches.has(required)) return block(`${required} is required`);
  }
  for (const [flag, expected] of Object.entries(REQUIRED_VALUES[role])) {
    const value = values.get(flag);
    if (value === undefined) return block(`${flag} ${expected === '' ? '""' : expected} is required`);
    const ok = flag === '--tools' ? sameToolSet(value, expected) : value === expected;
    if (!ok) return block(`${flag} must be ${expected === '' ? '"" (no tools)' : `"${expected}"`}, not "${value}"`);
  }
  const model = values.get('--model');
  if (model !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._:@/[\]-]{0,99}$/.test(model)) return block('the model name has unexpected characters');
  const budget = values.get('--max-budget-usd');
  if (budget !== undefined && !(Number(budget) > 0)) return block('--max-budget-usd must be a positive number');

  return allowed('claude.permissions', role === 'planning' ? 'Planning runs with no tools, no MCP servers and no permission prompts.' : 'Execution runs with file tools only, restricted to the workspace, with no MCP servers.', `claude ${role}`);
}
