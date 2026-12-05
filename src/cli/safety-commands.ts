import { loadConfig, type Env } from '../factory/config.js';
import { FileTicketRepository, formatValidationIssues } from '../factory/tickets/index.js';
import { defaultSafetyEngine, type SafetyEngine } from '../safety/engine.js';
import { formatFinding } from '../safety/policy.js';
import type { SafetyAssessment, SafetyDecision } from '../types/index.js';
import type { TicketCliDeps } from './ticket-commands.js';

export interface SafetyCommandContext {
  readonly rootDir: string;
  readonly env: Env;
  readonly tickets: TicketCliDeps;
  /** Defaults to the central policy. */
  readonly safety?: SafetyEngine;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
}

export const SAFETY_USAGE = `Usage:
  factory safety <ticket-id> [--json]   Assess a stored ticket against the safety policy
  factory safety --policies [--json]    List the safety policies and where they are enforced

Exit codes: 0 allowed, 3 requires_review, 4 blocked, 1 error, 2 usage.
"factory execute" makes the same assessment (including the plan) before it
touches the workspace: it refuses "blocked", and runs "requires_review" only
with --accept-review.`;

export const SAFETY_EXIT_CODES: Readonly<Record<SafetyDecision, number>> = {
  allowed: 0,
  requires_review: 3,
  blocked: 4,
};

export function formatSafetyAssessment(ticketId: string, assessment: SafetyAssessment): string {
  const lines = [`Safety assessment for ${ticketId}  [${assessment.decision}]`, assessment.summary];
  if (assessment.findings.length > 0) {
    lines.push('Findings:', ...assessment.findings.map((f) => `  ${formatFinding(f)}`));
  }
  lines.push('This is a keyword-based check of the ticket text. Workspace isolation, Claude Code restrictions and validation still apply.');
  return lines.join('\n');
}

/** Runs `factory safety ...` and returns the exit code. */
export function runSafetyCommand(args: readonly string[], ctx: SafetyCommandContext): number {
  const json = args.includes('--json');
  const policies = args.includes('--policies');
  const rest = args.filter((a) => a !== '--json' && a !== '--policies');
  const unknown = rest.filter((a) => a.startsWith('-'));
  const engine = ctx.safety ?? defaultSafetyEngine;
  if (unknown.length > 0 || (policies && rest.length > 0) || (!policies && rest.length !== 1)) {
    ctx.stderr(`${unknown.length > 0 ? `Unknown option(s): ${unknown.join(' ')}\n\n` : ''}${SAFETY_USAGE}`);
    return 2;
  }

  if (policies) {
    ctx.stdout(
      json
        ? JSON.stringify(engine.policies, null, 2)
        : engine.policies.map((p) => `${p.id}  ${p.title}\n  Rule: ${p.rule}\n  Enforced by: ${p.enforcedBy}`).join('\n'),
    );
    return 0;
  }

  const config = loadConfig(ctx.rootDir, ctx.env);
  if (!config.ok) {
    ctx.stderr(`Invalid configuration:\n${config.issues.map((i) => `  ${i.key} ${i.message}`).join('\n')}`);
    return 1;
  }
  const found = new FileTicketRepository(ctx.tickets.storage, config.config.ticketsDir).get(rest[0] ?? '');
  if (!found.ok) {
    const details = found.error.issues ? `\n${formatValidationIssues(found.error.issues)}` : '';
    ctx.stderr(`${found.error.message}${details}`);
    return 1;
  }
  const assessment = engine.assessTicket(found.value);
  ctx.stdout(json ? JSON.stringify({ ticketId: found.value.id, ...assessment }, null, 2) : formatSafetyAssessment(found.value.id, assessment));
  return SAFETY_EXIT_CODES[assessment.decision];
}
