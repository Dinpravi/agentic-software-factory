/**
 * Recognises secrets by their content, independently of file names: private
 * key blocks and well-known token formats. Only high-confidence shapes are
 * listed, so ordinary code ("password" variables, test strings) is not
 * flagged. Results name the kind of secret and the line, never the value.
 */

export interface SecretPattern {
  readonly kind: string;
  /** Global, so it can be used with matchAll and replace. */
  readonly pattern: RegExp;
}

export const SECRET_CONTENT_PATTERNS: readonly SecretPattern[] = [
  { kind: 'private key', pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?-----/g },
  { kind: 'AWS access key ID', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: 'AWS secret access key', pattern: /\baws_secret_access_key\s*[=:]\s*["']?[A-Za-z0-9/+=]{40}\b/gi },
  { kind: 'GitHub token', pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})\b/g },
  { kind: 'GitLab token', pattern: /\bglpat-[A-Za-z0-9_-]{20,}\b/g },
  { kind: 'Slack token', pattern: /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g },
  { kind: 'Google API key', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { kind: 'Anthropic API key', pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { kind: 'OpenAI API key', pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}/g },
  { kind: 'Stripe secret key', pattern: /\b[rs]k_live_[0-9A-Za-z]{16,}\b/g },
  { kind: 'npm token', pattern: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { kind: 'private key in JSON', pattern: /"private_key"\s*:\s*"-----BEGIN/g },
];

export interface SecretMatch {
  readonly kind: string;
  /** 1-based line of the first occurrence. */
  readonly line: number;
}

/** Secrets found in `text`: one entry per kind, with the line of its first occurrence. No values. */
export function findSecretsInText(text: string): SecretMatch[] {
  const found: SecretMatch[] = [];
  for (const { kind, pattern } of SECRET_CONTENT_PATTERNS) {
    pattern.lastIndex = 0;
    const match = pattern.exec(text);
    pattern.lastIndex = 0;
    if (match === null) continue;
    const line = text.slice(0, match.index).split('\n').length;
    found.push({ kind, line });
  }
  return found.sort((a, b) => a.line - b.line);
}

/** Describes matches without values, e.g. "private key (line 1), GitHub token (line 4)". */
export function describeSecrets(matches: readonly SecretMatch[]): string {
  return matches.map((m) => `${m.kind} (line ${m.line})`).join(', ');
}
