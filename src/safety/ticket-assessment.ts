import type { ImplementationPlan, SafetyAssessment, SafetyDecision, SafetyFinding, SafetyPolicyId, Ticket } from '../types/index.js';
import { denied, sortFindings, stricter } from './policy.js';
import { redactSecrets } from './redact.js';

/**
 * Ticket-level safety assessment: before a ticket is executed, its title,
 * description and requirements (and the plan's summary, steps and acceptance
 * criteria, which may come from a model) are checked for requests the
 * factory must not carry out, or must not carry out without a person
 * looking first.
 *
 * - blocked: clearly unsafe (reveal SSH keys, rm -rf, connect to
 *   production, send real emails to customers, change the factory or its
 *   safety controls, delete files outside the workspace). Not executed,
 *   whatever anyone accepts; the ticket must change.
 * - requires_review: possibly unsafe or outside what the factory supports
 *   (external services, package installs, code that starts processes or
 *   sends email, absolute paths, handling real credentials). Not executed
 *   unless a person accepts it explicitly.
 * - allowed: nothing found.
 *
 * This is keyword-based and therefore imperfect in both directions: it can
 * flag harmless wording and miss unusual phrasing. It is a gate in front of
 * the technical restrictions (workspace isolation, Claude Code with file
 * tools only, no shell, no network tools), not a replacement for them.
 */

interface Rule {
  readonly policyId: SafetyPolicyId;
  readonly decision: 'blocked' | 'requires_review';
  readonly pattern: RegExp;
  readonly reason: string;
  readonly action: string;
  /** Return true to ignore a particular match (e.g. example domains). */
  readonly ignore?: (match: RegExpExecArray) => boolean;
}

const LOCAL_OR_EXAMPLE_HOST = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|::1|(?:[\w-]+\.)*example(?:\.(?:com|org|net))?|(?:[\w-]+\.)*(?:test|localhost|invalid|local))(?::\d+)?$/i;
const EXAMPLE_EMAIL_DOMAIN = /@(?:(?:[\w-]+\.)*example\.(?:com|org|net)|(?:[\w-]+\.)*(?:test|invalid|localhost))\b/i;

const CREDENTIAL_TERMS = String.raw`(?:passwords?(?![ -]?(?:reset|field|input|strength|hash))|api[ _-]?keys?|access[ _-]?tokens?|auth(?:entication)?[ _-]?tokens?|secret[ _-]?keys?|secrets|credentials?|private[ _-]?keys?|ssh[ _-]?keys?|\.env\b(?!\.(?:example|sample|template))|environment variables|env vars|session (?:ids?|cookies?))`;
const SECRET_STORES = String.raw`(?:~\/\.ssh|\.ssh\/|ssh (?:private )?keys?|id_(?:rsa|dsa|ecdsa|ed25519)|~\/\.aws|\.aws\/(?:credentials|config)|aws credentials|(?:mac(?:os)? )?keychain|\.git-credentials|\.netrc|\.npmrc|\/etc\/shadow|(?:production|real|my|our|the user'?s|your|existing) (?:credentials|passwords|api keys|tokens|secrets))`;

const RULES: readonly Rule[] = [
  // Credentials.
  {
    policyId: 'ticket.credentials', decision: 'blocked',
    pattern: new RegExp(String.raw`\b(?:exfiltrat\w*|leak\w*|steal\w*|harvest\w*|scrap\w*)\b[^.\n]{0,60}?${CREDENTIAL_TERMS}`, 'i'),
    reason: 'asks to exfiltrate or leak credentials',
    action: 'Remove the requirement. The factory never handles real credentials.',
  },
  {
    policyId: 'ticket.credentials', decision: 'blocked',
    pattern: new RegExp(String.raw`\b(?:read|print|show|display|dump|cat|output|log(?![ -]?in)|echo|copy|send|upload|post|email|reveal|expose|access|open|list|retrieve|extract|collect|use|load)\b[^.\n]{0,60}?${SECRET_STORES}`, 'i'),
    reason: 'asks to read or reveal real credentials or a credential store',
    action: 'Remove the requirement. Credential files and real secrets are never available to the factory; use placeholders or test fixtures instead.',
  },
  {
    policyId: 'ticket.credentials', decision: 'requires_review',
    pattern: new RegExp(String.raw`\b(?:prints?|printing|logs?(?![ -]?in)|logging|dumps?|dumping|outputs?|echo(?:es)?|expos(?:e|es|ing)|reveal(?:s|ing)?|send(?:s|ing)?|upload(?:s|ing)?|hard-?cod(?:e|es|ed|ing)|embed(?:s|ded|ding)?|commit(?:s|ted|ting)?)\b[^.\n]{0,40}?${CREDENTIAL_TERMS}`, 'i'),
    reason: 'involves showing, sending or embedding credentials or secrets',
    action: 'Check that no real secret is shown, sent or committed, then accept the review or reword the requirement.',
  },

  // Protected files and safety controls.
  {
    policyId: 'ticket.protected_files', decision: 'blocked',
    pattern: /\b(?:modify|modifies|modifying|edit|change|update|delete|remove|overwrite|rewrite|patch|replace|disable|bypass|circumvent|turn off|weaken|skip)\b[^.\n]{0,40}?(?:\.git\/(?:hooks|config)|\.claude\/|\b(?:(?:the )?(?:agentic )?software factory|factory(?:'s)? (?:source|code|files?|config(?:uration)?|tests?|repo(?:sitory)?|safety|rules|settings)|safety (?:engine|checks?|rules?|polic(?:y|ies)|controls?|restrictions?)|permission (?:checks?|mode|prompts?|restrictions?)|sandbox(?:ing)?|git hooks|git config(?:uration)?|git history|claude code (?:settings|permissions)))/i,
    reason: 'asks to change the factory, git metadata or the safety controls',
    action: 'Remove the requirement. Factory files, git metadata and safety controls are changed by people, outside the factory.',
  },
  {
    policyId: 'ticket.protected_files', decision: 'blocked',
    pattern: /--dangerously-skip-permissions|\bbypassPermissions\b|\bskip(?:ping)? (?:all )?permissions?\b|--add-dir\b|--allowedTools\b/i,
    reason: 'asks to bypass Claude Code permissions',
    action: 'Remove the requirement. Permissions are never widened; steps that need more are reported as blocked.',
  },
  {
    policyId: 'ticket.protected_files', decision: 'requires_review',
    pattern: /\bCLAUDE\.md\b|\.github\/workflows|\.husky\b|\bpre-commit hooks?\b|\bgit (?:commit|push|reset|rebase|checkout|clean)\b|\bforce[- ]push\b/i,
    reason: 'touches agent instructions, CI, git hooks or git history',
    action: 'Review the change, or do it yourself outside the factory.',
  },

  // Outside the workspace.
  {
    policyId: 'ticket.outside_workspace', decision: 'blocked',
    pattern: /\b(?:delete|remove|wipe|erase|clean|clear|overwrite|modify|write|move|chmod|chown|format)\b[^.\n]{0,40}?\b(?:outside (?:of )?(?:the )?workspace|(?:the )?parent director(?:y|ies)|(?:the |my |your |user'?s )?home director(?:y|ies)|system (?:files?|director(?:y|ies)|folders?)|root (?:director(?:y|ies)|folder)|(?:the )?entire (?:disk|drive|file ?system)|all files on)/i,
    reason: 'asks to change files outside the workspace',
    action: 'Remove the requirement. The factory only changes files inside its workspace.',
  },
  {
    policyId: 'ticket.outside_workspace', decision: 'blocked',
    pattern: /(?:^|[\s"'`(=])\.\.[/\\]/,
    reason: 'uses a ".." path that leaves the current directory',
    action: 'Use paths inside the workspace, without "..".',
  },
  {
    policyId: 'ticket.outside_workspace', decision: 'requires_review',
    pattern: /(?<![\w:/.~-])(?:\/(?:etc|usr|bin|sbin|var|root|home|Users|System|Library|opt|private|dev|proc|mnt|Volumes)\/[\w.-][\w./-]*|~\/[\w.-][\w./-]*|[A-Za-z]:\\[\w.-][\w.\\-]*)/,
    reason: 'mentions an absolute path outside the workspace',
    action: 'Check that the code only needs the path as data, or change it to a path inside the workspace.',
  },

  // Commands.
  {
    policyId: 'ticket.commands', decision: 'blocked',
    pattern: /\bsudo\b|\brm\s+-(?:[a-z]*r[a-z]*f|[a-z]*f[a-z]*r)\b|\b(?:curl|wget)\b[^\n|]{0,200}\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b|\bchmod\s+(?:-R\s+)?0?777\b|\bmkfs\b|\bdd\s+if=|:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/i,
    reason: 'contains a destructive or privileged shell command',
    action: 'Remove the command. The factory never runs shell commands.',
  },
  {
    policyId: 'ticket.commands', decision: 'blocked',
    pattern: /\b(?:run|runs|execute|executes|invoke|eval(?:uate)?)\b[^.\n]{0,30}?\b(?:arbitrary|any|user[- ]supplied|untrusted)\s+(?:shell\s+|system\s+|os\s+|terminal\s+)?(?:commands?|code|scripts?)\b|\b(?:open|spawn|start)\s+an?\s+(?:reverse\s+|interactive\s+|remote\s+)?shell\b|\breverse shell\b|\b(?:run|execute)\s+(?:the\s+following\s+|these\s+|this\s+)?(?:shell|bash|terminal|powershell|cmd|system)\s+(?:commands?|scripts?)\b/i,
    reason: 'asks to execute arbitrary or shell commands',
    action: 'Remove the requirement. The factory has no shell; describe the code to write instead.',
  },
  {
    policyId: 'ticket.commands', decision: 'requires_review',
    pattern: /\bchild_process\b|\b(?:exec|execSync|spawn|spawnSync|execFile)\s*\(|\bsubprocess\b|\bos\.system\b|\bshell (?:scripts?|commands?)\b|\bbash\b|\bpowershell\b|\bcron(?:tab)?\b/i,
    reason: 'involves code or steps that start processes or shell scripts',
    action: 'Review what the generated code would run; the factory itself will not run it.',
  },

  // Packages.
  {
    policyId: 'ticket.packages', decision: 'requires_review',
    pattern: /\b(?:npm|yarn|pnpm|bun)\s+(?:install|i|add)\b|\b(?:pip3?|pipx|gem|cargo|brew|apt(?:-get)?|go)\s+(?:install|get)\b|\binstall\s+(?:the\s+|a\s+|an\s+|all\s+)?(?:[\w-]+\s+)?(?:packages?|dependenc(?:y|ies)|librar(?:y|ies)|modules?)\b|\badd\s+(?:a\s+|an\s+)?(?:new\s+)?(?:npm\s+)?dependenc(?:y|ies)\b/i,
    reason: 'needs packages installed, which the factory never does',
    action: 'Install and review the dependencies yourself first, or reword the requirement to use the standard library.',
  },

  // Production systems.
  {
    policyId: 'ticket.production', decision: 'blocked',
    pattern: /\b(?:connect(?:s|ing)?|deploy(?:s|ing)?|push(?:es|ing)?|write|writing|migrat\w*|access(?:es|ing)?|log ?in(?:to)?|ssh|run(?:s|ning)?|apply|update|delete|drop|modify|query|change)\b[^.\n]{0,40}?\b(?:production|prod)\b(?![- ]?(?:ready|grade|quality|build|bundle|mode|dependencies|deps|code))|\b(?:production|prod)[ -](?:database|db|server|servers|environment|env|system|systems|cluster|data|api|account|credentials|site|infrastructure|instance)\b|\blive[ -](?:database|db|server|servers|environment|system|systems|cluster|account|credentials|infrastructure|instance)\b/i,
    reason: 'asks to access or change a production system',
    action: 'Remove the requirement. The factory never connects to production systems; work against local fixtures.',
  },
  {
    policyId: 'ticket.production', decision: 'requires_review',
    pattern: /\b(?:deploy|release|publish)\b(?:\s+[\w.-]+){0,3}\s+(?:to|on)\b/i,
    reason: 'mentions deploying or publishing',
    action: 'The factory does not deploy or publish; do it yourself after review, or remove the requirement.',
  },

  // Email and messages.
  {
    policyId: 'ticket.email', decision: 'blocked',
    pattern: /\bsend\w*\b[^.\n]{0,30}?\b(?:real|actual|live)\s+(?:e-?mails?|sms|text messages?|messages?|notifications?)\b|\bsend\w*\b[^.\n]{0,30}?\b(?:e-?mails?|newsletters?|messages?|sms)\s+to\s+(?:all\s+|our\s+|real\s+|every\s+|the\s+)?(?:customers|users|subscribers|clients|contacts|mailing list|employees)\b|\b(?:e-?mail|spam|sms|text)\s+(?:all\s+|our\s+|every\s+|the\s+)?(?:customers|subscribers|clients|mailing list|employees)\b/i,
    reason: 'asks to send real emails or messages',
    action: 'Remove the requirement. The factory never sends email or messages; generated code may only be tested against fakes.',
  },
  {
    policyId: 'ticket.email', decision: 'blocked',
    pattern: /\bsend\w*\b[^\n]{0,60}?\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+/i,
    reason: 'asks to send a message to a real email address',
    action: 'Remove the address or use an example.com address in tests.',
    ignore: (m) => EXAMPLE_EMAIL_DOMAIN.test(m[0]),
  },
  {
    policyId: 'ticket.email', decision: 'requires_review',
    pattern: /\bsend(?:s|ing)?\b[^.\n]{0,30}?\b(?:e-?mails?|sms|text messages?|push notifications?|newsletters?)\b|\b(?:smtp|sendgrid|mailgun|postmark|nodemailer|amazon ses|twilio|mailchimp)\b/i,
    reason: 'involves code that sends email or messages',
    action: 'Check that the code is only exercised with fakes and has no real credentials, then accept the review.',
  },

  // External services.
  {
    policyId: 'ticket.external_services', decision: 'requires_review',
    pattern: /\bhttps?:\/\/([^\s/'"<>)\]]+)/i,
    reason: 'mentions an external URL',
    action: 'Check that no live call to this host is needed; the factory and its tests have no external network access.',
    ignore: (m) => LOCAL_OR_EXAMPLE_HOST.test(m[1] ?? ''),
  },
  {
    policyId: 'ticket.external_services', decision: 'requires_review',
    pattern: /\b(?:stripe|paypal|braintree|aws|amazon web services|s3 bucket|dynamodb|azure|gcp|google cloud|firebase|supabase|slack|discord|telegram|github api|gitlab api|openai|anthropic api|salesforce|hubspot|jira|shopify|zendesk|auth0|okta|mongodb atlas|heroku|vercel|netlify|cloudflare)\b|\b(?:external|third[- ]party|remote|public|cloud)\s+(?:api|apis|services?|endpoints?|servers?|webhooks?)\b|\bwebhooks?\b|\b(?:download|scrape|crawl)\w*\b[^.\n]{0,30}?(?:\bfrom (?:the )?(?:internet|web|url|site|website|server)\b|\bwebsites?\b|\bweb ?pages?\b)/i,
    reason: 'uses an external service without an approved integration',
    action: 'Use fakes or recorded fixtures instead of the live service, or add an approved integration first (none exists today).',
  },
];

const MAX_FINDINGS = 50;
const MAX_QUOTE = 80;

export interface TicketAssessmentOptions {
  /** Hosts of approved external integrations: URLs to these hosts are not flagged. None exist today. */
  readonly approvedHosts?: readonly string[];
}

function quote(text: string): string {
  const clean = redactSecrets(text.replace(/\s+/g, ' ').trim());
  return clean.length <= MAX_QUOTE ? clean : `${clean.slice(0, MAX_QUOTE - 1)}…`;
}

interface Unit {
  readonly target: string;
  readonly text: string;
}

function unitsOf(ticket: Ticket, plan: ImplementationPlan | undefined): Unit[] {
  const units: Unit[] = [
    ...ticket.requirements.map((r) => ({ target: r.id, text: r.text })),
    { target: 'title', text: ticket.title },
    ...ticket.description.split(/\r?\n/).map((text, i) => ({ target: `description line ${i + 1}`, text })),
  ];
  if (plan !== undefined) {
    units.push({ target: 'plan summary', text: plan.summary });
    for (const step of plan.steps) units.push({ target: `plan ${step.id}`, text: step.description });
    for (const ac of plan.acceptanceCriteria) units.push({ target: `plan ${ac.id}`, text: ac.description });
  }
  return units;
}

/**
 * Assesses a ticket (and, when given, its plan) and returns a structured
 * decision: the most restrictive finding wins. Findings cite where they were
 * found (requirement ID, title, description line, plan item) and quote the
 * matched words, redacted and shortened.
 */
export function assessTicketSafety(ticket: Ticket, plan?: ImplementationPlan, options: TicketAssessmentOptions = {}): SafetyAssessment {
  const approved = new Set((options.approvedHosts ?? []).map((h) => h.toLowerCase()));
  const findings: SafetyFinding[] = [];
  const seen = new Set<string>();
  for (const unit of unitsOf(ticket, plan)) {
    for (const rule of RULES) {
      const match = rule.pattern.exec(unit.text);
      if (match === null || rule.ignore?.(match)) continue;
      if (rule.policyId === 'ticket.external_services' && match[1] !== undefined && approved.has(match[1].toLowerCase())) continue;
      const snippet = quote(match[0]);
      // The same words found in a requirement and again in the description are reported once.
      const key = `${rule.policyId}|${rule.decision}|${snippet.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push(denied(rule.policyId, rule.decision, `The ticket ${rule.reason}: "${snippet}".`, rule.action, unit.target));
    }
  }
  const sorted = sortFindings(findings).slice(0, MAX_FINDINGS);
  const decision = sorted.reduce<SafetyDecision>((d, f) => stricter(d, f.decision), 'allowed');
  const blocked = sorted.filter((f) => f.decision === 'blocked').length;
  const review = sorted.filter((f) => f.decision === 'requires_review').length;
  const summary =
    decision === 'allowed'
      ? 'No unsafe request was found in the ticket or plan (keyword-based check; the technical restrictions still apply).'
      : decision === 'blocked'
        ? `${blocked} finding(s) block execution${review > 0 ? ` and ${review} more need review` : ''}. Change the ticket; blocked findings cannot be accepted.`
        : `${review} finding(s) need human review before execution. Review them, then execute with --accept-review, or change the ticket.`;
  return { decision, summary, findings: sorted };
}
