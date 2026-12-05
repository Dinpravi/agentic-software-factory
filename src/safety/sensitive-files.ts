/**
 * Files that typically hold credentials or personal configuration. The
 * executor refuses to run in a workspace containing them, so an execution
 * provider can never read them. Mirrors the credential patterns in .gitignore.
 */

/** Templates without real values, which are safe to keep. */
const SAFE_ENV_TEMPLATES = new Set(['.env.example', '.env.sample', '.env.template']);

const SENSITIVE_NAMES: readonly RegExp[] = [
  /^\.env(?:\..+)?$/i,
  /\.(?:pem|key|p12|pfx|keystore|jks)$/i,
  /^id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?$/i,
  /^credentials.*\.json$/i,
  /^secrets.*\.json$/i,
  /^service-account.*\.json$/i,
  /^\.(?:npmrc|netrc|pgpass|git-credentials|pypirc)$/i,
];

/** True for a file name (not a path) that looks like it holds secrets. */
export function isSensitiveFileName(name: string): boolean {
  if (SAFE_ENV_TEMPLATES.has(name.toLowerCase())) return false;
  return SENSITIVE_NAMES.some((pattern) => pattern.test(name));
}
