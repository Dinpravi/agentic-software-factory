/**
 * Evidence declarations: the explicit, deterministic link between an
 * executed test case and the acceptance criteria it verifies.
 *
 * A test case is acceptance-criteria evidence only when its name (as
 * reported by the test runner) contains exactly one declaration naming the
 * selected ticket and the criteria it checks:
 *
 *   [evidence T-20261205-0123456789ab AC1] submits a complete enquiry
 *   [evidence T-20261205-0123456789ab AC2,AC3] rejects a bad email
 *
 * Criterion IDs alone ("AC1: ...") are not evidence: they repeat across
 * tickets. The validator never interprets assertions; it only checks the
 * declaration against the ticket and the plan's criteria.
 */

const TICKET_ID = 'T-\\d{8}-[0-9a-f]{12}';
const CRITERION_ID = 'AC[1-9]\\d*';

/** Exactly one well-formed declaration, as a whole bracketed segment. */
const DECLARATION = new RegExp(`^\\[evidence (${TICKET_ID}) (${CRITERION_ID}(?:, ?${CRITERION_ID})*)\\]$`);

/** Anything that looks like an attempt at a declaration (checked case-insensitively, so near misses are reported). */
const ATTEMPT = /\[\s*evidence\b/gi;

export type EvidenceDeclaration =
  | { readonly kind: 'none' }
  | { readonly kind: 'declared'; readonly ticketId: string; readonly criterionIds: readonly string[] }
  | { readonly kind: 'invalid'; readonly reason: string };

/** Number of "[" in `text` not closed by a later "]". */
function unclosedBrackets(text: string): number {
  let depth = 0;
  for (const ch of text) {
    if (ch === '[') depth++;
    else if (ch === ']' && depth > 0) depth--;
  }
  return depth;
}

/** Parses the evidence declaration in a test case name. */
export function parseEvidenceDeclaration(testName: string): EvidenceDeclaration {
  const starts = [...testName.matchAll(ATTEMPT)].map((m) => m.index);
  if (starts.length === 0) return { kind: 'none' };
  if (starts.length > 1) return { kind: 'invalid', reason: 'it contains more than one evidence declaration' };
  const start = starts[0] ?? 0;
  const end = testName.indexOf(']', start);
  const segment = end === -1 ? testName.slice(start) : testName.slice(start, end + 1);
  const match = DECLARATION.exec(segment);
  // Extra or nested brackets ("[[evidence ...]]", "[ [evidence ...]", "[evidence ...]]") are malformed:
  // the declaration must not sit inside an unclosed "[" or be followed directly by another "]".
  const enclosed = unclosedBrackets(testName.slice(0, start)) > 0 || (end !== -1 && testName[end + 1] === ']');
  if (!match || match[1] === undefined || match[2] === undefined || enclosed) {
    return { kind: 'invalid', reason: 'its evidence declaration is malformed (expected "[evidence <ticket-id> AC1]" or "[evidence <ticket-id> AC1,AC2]")' };
  }
  const criterionIds = match[2].split(/, ?/);
  if (new Set(criterionIds).size !== criterionIds.length) return { kind: 'invalid', reason: 'its evidence declaration lists a criterion more than once' };
  return { kind: 'declared', ticketId: match[1], criterionIds };
}

/** The declaration a test name must contain to verify `criterionIds` of `ticketId`. */
export function formatEvidenceDeclaration(ticketId: string, criterionIds: readonly string[]): string {
  return `[evidence ${ticketId} ${criterionIds.join(',')}]`;
}

export type CaseEvidence =
  | { readonly kind: 'evidence'; readonly criterionIds: readonly string[] }
  | { readonly kind: 'none' }
  | { readonly kind: 'ignored'; readonly reason: string };

/**
 * Decides what one executed test case proves for the selected ticket. A
 * declaration counts only as a whole: if it names another ticket or any ID
 * that is not one of the plan's criteria, none of it counts.
 */
export function caseEvidence(testName: string, ticketId: string, criterionIds: ReadonlySet<string>): CaseEvidence {
  const declaration = parseEvidenceDeclaration(testName);
  if (declaration.kind === 'none') return declaration;
  if (declaration.kind === 'invalid') return { kind: 'ignored', reason: declaration.reason };
  if (declaration.ticketId !== ticketId) {
    return { kind: 'ignored', reason: `it declares evidence for another ticket (${declaration.ticketId}), not ${ticketId}` };
  }
  const unknown = declaration.criterionIds.filter((id) => !criterionIds.has(id));
  if (unknown.length > 0) {
    return { kind: 'ignored', reason: `it declares ${unknown.join(', ')}, which ${unknown.length === 1 ? 'is not an acceptance criterion' : 'are not acceptance criteria'} of ${ticketId}` };
  }
  return { kind: 'evidence', criterionIds: declaration.criterionIds };
}
