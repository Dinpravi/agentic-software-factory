/**
 * Files that typically hold credentials or personal configuration. The
 * executor refuses to run in a workspace containing them, so an execution
 * provider can never read them, and validation never reads them. Detection
 * uses the file name, the directories it is in, and (in secrets.ts) the
 * file's contents, so it does not rely on extensions alone.
 */

/** Templates without real values, which are safe to keep. */
const SAFE_ENV_TEMPLATES = new Set(['.env.example', '.env.sample', '.env.template', '.env.dist', '.env.defaults']);

const SENSITIVE_NAMES: readonly RegExp[] = [
  /^\.env(?:\..+)?$/i,
  /^[\w.-]+\.env$/i,
  /\.(?:pem|key|p12|pfx|p8|ppk|keystore|jks|kdbx|gpg|pgp|ovpn|tfvars|tfstate)$/i,
  /\.tfstate\.backup$/i,
  /^id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?(?:\.pub)?$/i,
  /^credentials$/i,
  /^credentials.*\.(?:json|ya?ml|xml|ini|csv|txt|cfg|conf|toml)$/i,
  /^secrets?(?:[._-].*)?\.(?:json|ya?ml|toml|ini|txt|env)$/i,
  /^service[-_]?account.*\.json$/i,
  /^application_default_credentials\.json$/i,
  /^client_secret.*\.json$/i,
  /^\.(?:npmrc|netrc|pgpass|git-credentials|pypirc|htpasswd|boto|s3cfg|dockercfg|vault-token|gitconfig|bash_history|zsh_history)$/i,
  /^_netrc$/i,
  /^kubeconfig$/i,
  /^wallet\.dat$/i,
  /^authorized_keys$/i,
  /^known_hosts$/i,
];

/** Directories whose contents are credentials or personal configuration. */
const SENSITIVE_DIRS: readonly string[] = ['.ssh', '.aws', '.gnupg', '.azure', '.kube', '.docker', '.gcloud', '.password-store'];

/** Multi-segment locations (lowercase, "/"-separated) of credential stores. */
const SENSITIVE_SUFFIXES: readonly string[] = ['.config/gcloud/', '.config/gh/hosts.yml', '.config/hub', '.terraform.d/credentials.tfrc.json'];

/** True for a file name (not a path) that looks like it holds secrets. */
export function isSensitiveFileName(name: string): boolean {
  if (SAFE_ENV_TEMPLATES.has(name.toLowerCase())) return false;
  return SENSITIVE_NAMES.some((pattern) => pattern.test(name));
}

/**
 * True for a "/"-separated relative path that looks like it holds secrets:
 * a sensitive file name, anything inside a credential directory such as
 * .ssh/ or .aws/, or a known credential store location.
 */
export function isSensitivePath(rel: string): boolean {
  const parts = rel.split('/').filter((p) => p !== '');
  const name = parts[parts.length - 1] ?? '';
  if (isSensitiveFileName(name)) return true;
  if (parts.slice(0, -1).some((dir) => SENSITIVE_DIRS.includes(dir.toLowerCase()))) return true;
  const lower = `${parts.join('/').toLowerCase()}`;
  return SENSITIVE_SUFFIXES.some((s) => lower === s.replace(/\/$/, '') || lower.startsWith(s) || lower.includes(`/${s}`));
}
