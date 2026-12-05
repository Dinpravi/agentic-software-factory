/**
 * Removes secrets from text before it is shown or logged, for example the
 * stderr of an external tool included in an error message.
 *
 * Two layers:
 * 1. The values of environment variables whose names look sensitive
 *    (…KEY, …TOKEN, …SECRET, …PASSWORD, …) are replaced wherever they occur.
 * 2. Common credential shapes are replaced even when not in the environment:
 *    private key blocks, the token formats in secrets.ts (cloud, GitHub,
 *    Slack, Stripe, ... keys), bearer tokens and `key=value` /
 *    `"key": "value"` pairs.
 */

import { SECRET_CONTENT_PATTERNS } from './secrets.js';

export const REDACTED = '[REDACTED]';

const SENSITIVE_NAME = /(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|CREDENTIAL|COOKIE|SESSION|AUTH)/i;
/** Short values ("1", "true") would cause noise, not protect anything. */
const MIN_SECRET_LENGTH = 6;

const SECRET_PATTERNS: readonly RegExp[] = [
  // Whole private key blocks, then the token shapes shared with content detection.
  /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|$)/g,
  ...SECRET_CONTENT_PATTERNS.map((p) => p.pattern),
  /\bsk-ant-[A-Za-z0-9_-]{8,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  // api_key=..., "apiKey": "...", token: ..., password=...
  /\b((?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|secret|password|passwd|authorization)["']?\s*[:=]\s*["']?)[^\s"',;}]{4,}/gi,
];

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Values of environment variables with sensitive-looking names. */
export function sensitiveEnvValues(env: Readonly<Record<string, string | undefined>>): string[] {
  const values = new Set<string>();
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && value.length >= MIN_SECRET_LENGTH && SENSITIVE_NAME.test(name)) values.add(value);
  }
  // Longest first, so a value containing another is replaced whole.
  return [...values].sort((a, b) => b.length - a.length);
}

export function redactSecrets(text: string, env: Readonly<Record<string, string | undefined>> = {}): string {
  let out = text;
  for (const value of sensitiveEnvValues(env)) {
    out = out.replace(new RegExp(escapeRegExp(value), 'g'), REDACTED);
  }
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (_match, prefix: unknown) => (typeof prefix === 'string' ? `${prefix}${REDACTED}` : REDACTED));
  }
  return out;
}
