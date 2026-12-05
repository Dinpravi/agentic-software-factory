import type {
  AcceptanceCriterion,
  ComplexityEstimate,
  ImplementationStep,
  PlanAssumption,
  PlanDependency,
  PlanDraft,
  PlanRisk,
  PlatformAreaAssessment,
  PlatformAreaDefinition,
  PlatformAreaId,
  PlatformClassification,
  Ticket,
  TicketAcceptanceCriterion,
  TicketRequirement,
  UnresolvedQuestion,
} from '../../types/index.js';
import { formatEvidenceDeclaration } from '../validation/evidence-declaration.js';
import { MAX_PLAN_ITEMS } from './plan-validation.js';
import type { PlannerPort } from './port.js';

export const RULE_BASED_PROVIDER_NAME = 'rule-based';

/**
 * Words that suggest a platform area. Only used to *suggest* areas with low or
 * medium confidence; they say nothing about how to implement anything.
 * Matched as whole words, case-insensitively, with an optional plural "s".
 */
const AREA_KEYWORDS: Readonly<Record<PlatformAreaId, readonly string[]>> = {
  website_pages: ['website', 'web page', 'page', 'landing page', 'homepage', 'navigation', 'menu', 'footer', 'seo'],
  content: ['content', 'article', 'blog', 'cms', 'translation', 'news', 'editorial'],
  product_data: ['product data', 'product information', 'pim', 'attribute', 'specification', 'catalog', 'catalogue', 'sku', 'variant'],
  search_ai_assistant: ['search', 'assistant', 'chatbot', 'ai', 'autocomplete', 'facet'],
  leads_crm: ['lead', 'crm', 'contact form', 'newsletter', 'inquiry', 'enquiry', 'quote request'],
  customer_login: ['login', 'log in', 'sign in', 'password', 'customer account', 'sso', 'registration', 'authentication'],
  documents: ['document', 'pdf', 'datasheet', 'data sheet', 'manual', 'certificate', 'download'],
  prices_stock: ['price', 'pricing', 'stock', 'inventory', 'availability', 'discount'],
  webshop: ['webshop', 'web shop', 'online shop', 'cart', 'basket', 'checkout', 'payment', 'purchase'],
  operations_security: ['security', 'monitoring', 'backup', 'logging', 'gdpr', 'permission', 'role', 'deployment', 'uptime', 'vulnerability', 'encryption', 'audit'],
};

/** Requirement wording that states a dependency on something else. */
const DEPENDENCY_LANGUAGE =
  /\b(?:depends? on|dependent on|blocked by|requires?|prerequisites?|integrat(?:e|es|ed|ion) with|existing|third[- ]party|external)\b/i;

const QUOTE_LENGTH = 200;
const LOW_REQUIREMENTS = 3;
const MEDIUM_REQUIREMENTS = 10;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const AREA_PATTERNS: ReadonlyArray<{ area: PlatformAreaId; terms: ReadonlyArray<{ term: string; pattern: RegExp }> }> =
  (Object.keys(AREA_KEYWORDS) as PlatformAreaId[]).map((area) => ({
    area,
    terms: AREA_KEYWORDS[area].map((term) => ({
      term,
      pattern: new RegExp(`\\b${escapeRegExp(term).replace(/ /g, '\\s+')}s?\\b`, 'i'),
    })),
  }));

function quote(text: string): string {
  return text.length <= QUOTE_LENGTH ? `"${text}"` : `"${text.slice(0, QUOTE_LENGTH - 1).trimEnd()}…"`;
}

/** How a test step tells the executor to declare acceptance evidence (validation counts only declared tests). */
function evidenceHint(ticketId: string, exampleId: string): string {
  return `give each test case that verifies a criterion an evidence declaration in its name (for example "${formatEvidenceDeclaration(ticketId, [exampleId])} ..."); a criterion ID alone is not evidence.`;
}

function idList(ids: readonly string[]): string {
  return ids.join(', ');
}

function normalise(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/** Areas named by the ticket's own optional classification (category or labels). */
function explicitAreas(ticket: Ticket, areas: readonly PlatformAreaDefinition[]): PlatformAreaAssessment[] {
  const names = [ticket.classification?.category, ...(ticket.classification?.labels ?? [])].filter(
    (n): n is string => n !== undefined,
  );
  const out: PlatformAreaAssessment[] = [];
  for (const def of areas) {
    const match = names.find((n) => normalise(n) === normalise(def.id) || normalise(n) === normalise(def.label));
    if (match !== undefined) {
      out.push({
        area: def.id,
        confidence: 'high',
        rationale: `The ticket's own classification names "${match}".`,
        requirementIds: [],
      });
    }
  }
  return out;
}

function classify(ticket: Ticket, areas: readonly PlatformAreaDefinition[]): PlatformClassification {
  const explicit = explicitAreas(ticket, areas);
  const allowed = new Set<string>(areas.map((a) => a.id));
  const found: Array<PlatformAreaAssessment & { termCount: number }> = [];

  for (const { area, terms } of AREA_PATTERNS) {
    if (!allowed.has(area) || explicit.some((e) => e.area === area)) continue;
    const matchedTerms = new Set<string>();
    const requirementIds: string[] = [];
    let inTitle = false;
    for (const { term, pattern } of terms) {
      if (pattern.test(ticket.title)) {
        matchedTerms.add(term);
        inTitle = true;
      }
      for (const req of ticket.requirements) {
        // The section heading is the author's own wording too ("1. Customer Login").
        if (pattern.test(req.text) || (req.section !== undefined && pattern.test(req.section))) {
          matchedTerms.add(term);
          if (!requirementIds.includes(req.id)) requirementIds.push(req.id);
        }
      }
    }
    if (matchedTerms.size === 0) continue;
    requirementIds.sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
    const where = [inTitle ? 'the title' : '', requirementIds.length > 0 ? `${idList(requirementIds)} (text or section heading)` : '']
      .filter((w) => w !== '')
      .join(' and ');
    found.push({
      area,
      confidence: matchedTerms.size >= 2 ? 'medium' : 'low',
      rationale: `Keyword match, not semantic analysis: ${[...matchedTerms].map((t) => `"${t}"`).join(', ')} in ${where}.`,
      requirementIds,
      termCount: matchedTerms.size,
    });
  }

  const keywordAreas = found.map(({ termCount: _termCount, ...assessment }) => assessment);
  const all = [...explicit, ...keywordAreas];
  // A primary area only when the evidence clearly favours one.
  let primary: PlatformAreaId | undefined;
  if (explicit.length === 1) {
    primary = explicit[0]?.area;
  } else if (explicit.length === 0 && found.length > 0) {
    const sorted = [...found].sort((a, b) => b.termCount - a.termCount);
    const [first, second] = sorted;
    if (first && (second === undefined || first.termCount > second.termCount)) primary = first.area;
  }
  return primary === undefined ? { areas: all } : { areas: all, primary };
}

function estimateComplexity(ticket: Ticket, areaCount: number): ComplexityEstimate {
  const n = ticket.requirements.length;
  if (n === 0) {
    return { level: 'unknown', rationale: 'No requirements were identified in the ticket, so there is nothing to estimate.' };
  }
  const level = n <= LOW_REQUIREMENTS && areaCount <= 1 ? 'low' : n <= MEDIUM_REQUIREMENTS && areaCount <= 2 ? 'medium' : 'high';
  const caveat = ticket.clarification.required ? ' The ticket needs clarification, so the estimate may change.' : '';
  return {
    level,
    rationale:
      `Rule-based estimate from counts only: ${n} requirement${n === 1 ? '' : 's'} across ${areaCount} identified platform area${areaCount === 1 ? '' : 's'} ` +
      `(low: up to ${LOW_REQUIREMENTS} requirements and 1 area; medium: up to ${MEDIUM_REQUIREMENTS} and 2 areas; high: more). ` +
      `It does not assess technical difficulty.${caveat}`,
  };
}

/** Lines of the original description, split the same way the parser splits them. */
function descriptionLines(ticket: Ticket): string[] {
  const lines = ticket.description.split(/\r\n|\r|\n/);
  if (lines[0]?.startsWith('﻿')) lines[0] = lines[0].slice(1);
  return lines;
}

/** Words too common to link a criterion to a requirement. */
const LINK_STOPWORDS: ReadonlySet<string> = new Set([
  'about', 'above', 'after', 'again', 'against', 'also', 'and', 'are', 'been', 'before', 'being', 'below', 'between',
  'both', 'but', 'can', 'could', 'does', 'done', 'each', 'ensure', 'every', 'from', 'have', 'into', 'is', 'make',
  'more', 'most', 'must', 'need', 'needs', 'only', 'other', 'should', 'such', 'than', 'that', 'their', 'them', 'then',
  'there', 'these', 'they', 'this', 'those', 'through', 'under', 'used', 'user', 'users', 'using', 'very', 'when',
  'where', 'which', 'while', 'will', 'with', 'within', 'without', 'work', 'works', 'would', 'your', 'all', 'any',
  'add', 'create', 'display', 'displayed', 'show', 'shown', 'shows', 'correctly', 'successfully', 'properly',
]);

/** Significant words of a text, crudely singularised ("products" -> "product"). */
function significantWords(text: string): Set<string> {
  const words = text.toLowerCase().split(/[^a-z0-9]+/);
  const out = new Set<string>();
  for (const word of words) {
    if (word.length < 4 || LINK_STOPWORDS.has(word)) continue;
    out.add(word.length > 4 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word);
  }
  return out;
}

/**
 * Requirements a ticket-stated criterion shares a significant word with. A
 * rule, not an analysis: it can miss links or find weak ones, and a criterion
 * that shares no word cites no requirement rather than a guessed one.
 */
function linkedRequirements(criterion: TicketAcceptanceCriterion, reqs: readonly TicketRequirement[]): string[] {
  const words = significantWords(criterion.text);
  return reqs.filter((r) => [...significantWords(r.text)].some((w) => words.has(w))).map((r) => r.id);
}

function questionsFromTicket(ticket: Ticket): UnresolvedQuestion[] {
  const questions: Array<Omit<UnresolvedQuestion, 'id'>> = [];
  const lines = descriptionLines(ticket);
  const quotedLines = new Set<number>();
  for (const reason of ticket.clarification.reasons) {
    switch (reason.code) {
      case 'open_questions':
      case 'unresolved_markers':
        for (const line of reason.lines ?? []) {
          if (quotedLines.has(line)) continue;
          quotedLines.add(line);
          const text = lines[line - 1]?.trim() ?? '';
          // Copied from the ticket, so the question is the author's, not the planner's.
          questions.push({ question: text !== '' ? text : reason.message, lines: [line] });
        }
        break;
      case 'missing_title':
        questions.push({ question: 'What is the goal of this ticket? It has no clear title.' });
        break;
      case 'no_requirements':
        questions.push({ question: 'What should be built? No individual requirements were identified in the ticket.' });
        break;
      case 'too_short':
        questions.push({ question: 'Can the ticket be described in more detail? It is too short to plan from.' });
        break;
      case 'empty_acceptance_criteria':
        questions.push({ question: 'What are the acceptance criteria? The ticket has an acceptance criteria section, but it is empty.' });
        break;
      case 'acceptance_criterion_ids':
        questions.push({
          question: 'Which IDs should the acceptance criteria have? Some are duplicated, malformed or have no text.',
          ...(reason.lines !== undefined && reason.lines.length > 0 ? { lines: [...reason.lines] } : {}),
        });
        break;
    }
  }
  questions.sort((a, b) => (a.lines?.[0] ?? Infinity) - (b.lines?.[0] ?? Infinity));
  return questions.map((q, i) => ({ id: `Q${i + 1}`, ...q }));
}

/**
 * Deterministic provider: builds a plan from the ticket's structure with
 * fixed rules. It copies requirement text rather than rewording it, and its
 * rationales say plainly that they come from rules, not analysis. It is the
 * offline baseline and test provider until a model provider exists.
 */
export function createRuleBasedPlanner(): PlannerPort {
  return {
    name: RULE_BASED_PROVIDER_NAME,
    method: 'rule_based',
    plan(request) {
      const { ticket, platformAreas } = request;
      const reqs = ticket.requirements;
      if (reqs.length >= MAX_PLAN_ITEMS) {
        return Promise.resolve({
          ok: false,
          error: {
            message: `the ticket has ${reqs.length} requirements; the rule-based planner supports fewer than ${MAX_PLAN_ITEMS}`,
            retryable: false,
          },
        });
      }
      const declared = ticket.acceptanceCriteria?.length ?? 0;
      if (declared > MAX_PLAN_ITEMS) {
        return Promise.resolve({
          ok: false,
          error: {
            message: `the ticket has ${declared} acceptance criteria; a plan supports at most ${MAX_PLAN_ITEMS}`,
            retryable: false,
          },
        });
      }
      return Promise.resolve({ ok: true, value: buildDraft(ticket, platformAreas) });
    },
  };
}

/** One criterion per leaf requirement (for tickets that state no acceptance criteria of their own). */
function derivedCriteria(
  reqs: readonly TicketRequirement[],
  children: ReadonlyMap<string, readonly TicketRequirement[]>,
  byId: ReadonlyMap<string, TicketRequirement>,
): AcceptanceCriterion[] {
  return reqs
    .filter((r) => !children.has(r.id))
    .map((r, i) => {
      const parent = r.parentId !== undefined ? byId.get(r.parentId) : undefined;
      const leadIn = parent !== undefined && parent.text.endsWith(':') ? parent : undefined;
      return {
        id: `AC${i + 1}`,
        description: leadIn ? `${leadIn.text} ${r.text}` : r.text,
        requirementIds: leadIn ? [leadIn.id, r.id] : [r.id],
      };
    });
}

function buildDraft(ticket: Ticket, platformAreas: readonly PlatformAreaDefinition[]): PlanDraft {
  const reqs = ticket.requirements;
  const byId = new Map(reqs.map((r) => [r.id, r]));
  const children = new Map<string, TicketRequirement[]>();
  for (const r of reqs) {
    if (r.parentId !== undefined) children.set(r.parentId, [...(children.get(r.parentId) ?? []), r]);
  }
  const descendants = (id: string): string[] =>
    (children.get(id) ?? []).flatMap((c) => [c.id, ...descendants(c.id)]);

  // One step per top-level requirement, covering its nested items.
  const steps: ImplementationStep[] = reqs
    .filter((r) => r.parentId === undefined)
    .map((r, i) => {
      const nested = descendants(r.id);
      return {
        id: `S${i + 1}`,
        description: `Implement ${r.id}: ${quote(r.text)}${nested.length > 0 ? ` (including ${idList(nested)})` : ''}`,
        requirementIds: [r.id, ...nested],
        dependsOn: [],
      };
    });

  // The ticket's own acceptance criteria when it states them: same IDs and
  // text, never one per requirement. Otherwise (older tickets, or tickets
  // without such a section) one criterion per leaf requirement, in the
  // ticket's own words. A leaf under a lead-in line ("... containing:") keeps
  // the lead-in for context.
  const declared = ticket.acceptanceCriteria;
  const acceptanceCriteria: AcceptanceCriterion[] = declared !== undefined
    ? declared.map((c) => ({ id: c.id, description: c.text, requirementIds: linkedRequirements(c, reqs) }))
    : derivedCriteria(reqs, children, byId);

  if (steps.length > 0 && acceptanceCriteria.length > 0) {
    const cited = [...new Set(acceptanceCriteria.flatMap((c) => c.requirementIds))];
    steps.push({
      id: `S${steps.length + 1}`,
      description: declared !== undefined
        ? `Add automated tests that check the ticket's acceptance criteria ${idList(acceptanceCriteria.map((c) => c.id))}; ${evidenceHint(ticket.id, acceptanceCriteria[0]?.id ?? 'AC1')}`
        : `Add automated tests that check acceptance criteria AC1${acceptanceCriteria.length > 1 ? `–${acceptanceCriteria[acceptanceCriteria.length - 1]?.id ?? ''}` : ''}; ${evidenceHint(ticket.id, 'AC1')}`,
      // Tests cover the whole ticket when no criterion could be linked to a requirement.
      requirementIds: cited.length > 0 ? cited : reqs.filter((r) => r.parentId === undefined).map((r) => r.id),
      dependsOn: steps.map((s) => s.id),
    });
  }

  const dependencies: PlanDependency[] = reqs
    .filter((r) => DEPENDENCY_LANGUAGE.test(r.text))
    .map((r, i) => ({ id: `D${i + 1}`, description: `${r.id} states a dependency: ${quote(r.text)}`, requirementIds: [r.id] }));

  const platform = classify(ticket, platformAreas);
  const complexity = estimateComplexity(ticket, platform.areas.length);
  const unresolvedQuestions = questionsFromTicket(ticket);

  const assumptions: string[] = [
    'Requirements are taken exactly as written in the ticket; this plan adds no business requirements.',
    'Steps and estimates come from fixed rules (rule-based provider), not from an analysis of the problem.',
  ];
  if (declared !== undefined) {
    assumptions.push(
      "Acceptance criteria are the ticket's own, with their original IDs and text; none were derived from requirements.",
      'Links between acceptance criteria and requirements come from shared words (rule-based) and may be incomplete; a criterion without a shared word cites no requirement.',
    );
  }

  if (platform.areas.length === 0) {
    assumptions.push('No platform area could be identified from the ticket; the plan does not assume one.');
  } else if (platform.areas.some((a) => a.confidence !== 'high')) {
    assumptions.push('Platform areas were suggested by keyword matching and may be incomplete or wrong.');
  }
  if (dependencies.length === 0 && reqs.length > 0) {
    assumptions.push('The ticket states no dependencies, so none are listed; unstated dependencies may still exist.');
  }
  if (steps.length > 0) {
    assumptions.push('Each change is covered by automated tests (factory convention), hence the final test step.');
  }

  const risks: Array<Omit<PlanRisk, 'id'>> = [];
  if (ticket.clarification.required) {
    risks.push({
      description: 'The ticket is flagged for clarification; scope may change once its questions are answered.',
      requirementIds: [],
    });
  }
  if (platform.areas.length > 1) {
    const labels = platform.areas.map((a) => platformAreas.find((d) => d.id === a.area)?.label ?? a.area);
    risks.push({
      description: `The work may span ${platform.areas.length} platform areas (${labels.join(', ')}), which needs coordination.`,
      requirementIds: [],
    });
  }
  const prose = reqs.filter((r) => r.source === 'sentence').map((r) => r.id);
  if (prose.length > 0) {
    risks.push({
      description: `Requirements taken from prose sentences (${idList(prose)}) may be read differently by different people.`,
      requirementIds: prose,
    });
  }

  return {
    summary: ticket.title,
    platformAreas: platform,
    complexity,
    steps,
    acceptanceCriteria,
    dependencies,
    assumptions: assumptions.map((description, i) => ({ id: `A${i + 1}`, description }) satisfies PlanAssumption),
    risks: risks.map((r, i) => ({ id: `K${i + 1}`, ...r })),
    unresolvedQuestions,
  };
}
