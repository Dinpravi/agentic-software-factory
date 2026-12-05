import path from 'node:path';
import type { ClockPort } from '../adapters/clock.js';
import { fsErrorCode, type FileStoragePort } from '../adapters/filesystem.js';
import type { RandomPort } from '../adapters/random.js';
import { loadConfig, type Env } from '../factory/config.js';
import {
  FileTicketRepository,
  MAX_TICKET_LENGTH,
  createTicketIdGenerator,
  describeIngestError,
  formatValidationIssues,
  ingestTicket,
  maxTicketFileBytes,
} from '../factory/tickets/index.js';
import { defaultSafetyEngine } from '../safety/engine.js';
import type { Ticket } from '../types/index.js';

export interface TicketCliDeps {
  readonly storage: FileStoragePort;
  readonly clock: ClockPort;
  readonly random: RandomPort;
}

export interface TicketCommandContext {
  readonly rootDir: string;
  readonly cwd: string;
  readonly env: Env;
  readonly tickets: TicketCliDeps;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
}

export const TICKET_USAGE = `Usage:
  factory ticket add <file> [--json]   Parse a plain-text ticket file and store it
  factory ticket show <id> [--json]    Show a stored ticket
  factory ticket list [--json]         List stored tickets`;

export function formatTicket(ticket: Ticket): string {
  const lines = [
    `${ticket.id}  [${ticket.status}]  ${ticket.title}`,
    `Created: ${ticket.createdAt}`,
  ];
  if (ticket.requirements.length > 0) {
    lines.push('Requirements:');
    const depth = new Map<string, number>();
    for (const r of ticket.requirements) {
      const d = r.parentId !== undefined ? (depth.get(r.parentId) ?? 0) + 1 : 0;
      depth.set(r.id, d);
      lines.push(`${'  '.repeat(d + 1)}${r.id} (line ${r.line}): ${r.text}`);
    }
  }
  if (ticket.acceptanceCriteria !== undefined) {
    lines.push(ticket.acceptanceCriteria.length > 0 ? 'Acceptance criteria:' : 'Acceptance criteria: none listed');
    for (const c of ticket.acceptanceCriteria) {
      lines.push(`  ${c.id} (line ${c.line}${c.idSource === 'assigned' ? ', ID assigned' : ''}): ${c.text}`);
    }
  }
  if (ticket.clarification.required) {
    lines.push('Needs clarification:');
    for (const reason of ticket.clarification.reasons) {
      const at =
        reason.lines === undefined
          ? ''
          : ` (${reason.lines.length === 1 ? 'line' : 'lines'} ${reason.lines.join(', ')})`;
      lines.push(`  - ${reason.message}${at}`);
    }
  }
  return lines.join('\n');
}

/** Runs `factory ticket ...` and returns the exit code. */
export function runTicketCommand(args: readonly string[], ctx: TicketCommandContext): number {
  const json = args.includes('--json');
  const positional = args.filter((a) => a !== '--json');
  const unknownFlags = positional.filter((a) => a.startsWith('-'));
  const [sub, ...operands] = positional;

  if (unknownFlags.length > 0) {
    ctx.stderr(`Unknown option(s): ${unknownFlags.join(' ')}\n\n${TICKET_USAGE}`);
    return 2;
  }
  const expected = sub === 'list' ? 0 : 1;
  if (sub === undefined || !['add', 'show', 'list'].includes(sub) || operands.length !== expected) {
    ctx.stderr(TICKET_USAGE);
    return 2;
  }

  const config = loadConfig(ctx.rootDir, ctx.env);
  if (!config.ok) {
    ctx.stderr(`Invalid configuration:\n${config.issues.map((i) => `  ${i.key} ${i.message}`).join('\n')}`);
    return 1;
  }
  const repository = new FileTicketRepository(ctx.tickets.storage, config.config.ticketsDir);

  if (sub === 'list') {
    const listed = repository.list();
    if (!listed.ok) {
      ctx.stderr(listed.error.message);
      return 1;
    }
    const { tickets, skipped } = listed.value;
    if (json) {
      ctx.stdout(JSON.stringify(listed.value, null, 2));
    } else {
      ctx.stdout(
        tickets.length === 0
          ? 'No tickets.'
          : tickets.map((t) => `${t.id}  [${t.status}]  ${t.title}`).join('\n'),
      );
    }
    for (const s of skipped) ctx.stderr(`Skipped ${s.file}: ${s.reason}`);
    return 0;
  }

  const operand = operands[0] ?? '';

  if (sub === 'show') {
    const found = repository.get(operand);
    if (!found.ok) {
      const details = found.error.issues ? `\n${formatValidationIssues(found.error.issues)}` : '';
      ctx.stderr(`${found.error.message}${details}`);
      return 1;
    }
    ctx.stdout(json ? JSON.stringify(found.value, null, 2) : formatTicket(found.value));
    return 0;
  }

  // add
  const file = path.resolve(ctx.cwd, operand);
  let text: string;
  try {
    if (ctx.tickets.storage.fileSize(file) > maxTicketFileBytes()) {
      ctx.stderr(`Ticket rejected: ${operand} is too large (maximum ${MAX_TICKET_LENGTH} characters).`);
      return 1;
    }
    text = ctx.tickets.storage.readTextFile(file);
  } catch (error) {
    const code = fsErrorCode(error);
    ctx.stderr(
      code === 'ENOENT'
        ? `Ticket file not found: ${operand}`
        : `Could not read ticket file ${operand}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }

  const result = ingestTicket(text, {
    clock: ctx.tickets.clock,
    generateId: createTicketIdGenerator({ clock: ctx.tickets.clock, random: ctx.tickets.random }),
    repository,
  });
  if (!result.ok) {
    ctx.stderr(describeIngestError(result.error));
    return 1;
  }
  ctx.stdout(json ? JSON.stringify(result.value, null, 2) : `Saved ${formatTicket(result.value)}`);
  // Ingestion accepts any ticket text; the safety assessment is shown now and enforced at execution.
  const safety = defaultSafetyEngine.assessTicket(result.value);
  if (safety.decision !== 'allowed') {
    ctx.stderr(
      `Safety: ${safety.decision} (${safety.findings.length} finding(s)). ${safety.decision === 'blocked' ? 'Execution will be refused until the ticket changes.' : 'Execution will need --accept-review after a person reviews the findings.'} Run "factory safety ${result.value.id}" for details.`,
    );
  }
  return 0;
}
