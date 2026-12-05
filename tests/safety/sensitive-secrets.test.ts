import { describe, expect, it } from 'vitest';
import { REDACTED, redactSecrets } from '../../src/safety/redact.js';
import { describeSecrets, findSecretsInText } from '../../src/safety/secrets.js';
import { isSensitiveFileName, isSensitivePath } from '../../src/safety/sensitive-files.js';

/**
 * Fake secrets, assembled at runtime so no secret-shaped literal sits in the
 * source. None of them is a real credential.
 */
const FAKE = {
  aws: ['AK', 'IA', 'Z'.repeat(16)].join(''),
  github: ['gh', 'p_', 'x'.repeat(36)].join(''),
  slack: ['xo', 'xb-', '1'.repeat(12), '-fake'].join(''),
  google: ['AI', 'za', 'F'.repeat(35)].join(''),
  stripe: ['sk', '_live_', 'f'.repeat(24)].join(''),
  anthropic: ['sk-', 'ant-', 'fake'.repeat(6)].join(''),
  npm: ['np', 'm_', 'a'.repeat(36)].join(''),
  keyBlock: [`-----BEGIN ${'OPENSSH'} PRIVATE KEY-----`, 'ZmFrZWZha2VmYWtl', `-----END ${'OPENSSH'} PRIVATE KEY-----`].join('\n'),
} as const;

describe('sensitive file detection (names and locations, not only extensions)', () => {
  it.each([
    '.env', '.env.local', '.env.production', 'prod.env',
    'id_rsa', 'id_ed25519', 'id_ecdsa.pub',
    'server.pem', 'tls.key', 'cert.p12', 'store.jks', 'AuthKey.p8', 'putty.ppk', 'vault.kdbx',
    'credentials', 'credentials.json', 'credentials.yml', 'secrets.json', 'secret.yaml',
    'service-account-prod.json', 'client_secret_123.json', 'application_default_credentials.json',
    '.npmrc', '.netrc', '.pgpass', '.git-credentials', '.pypirc', '.htpasswd', '.s3cfg', '.vault-token',
    'kubeconfig', 'terraform.tfstate', 'prod.tfvars', 'terraform.tfstate.backup',
  ])('flags %s', (name) => {
    expect(isSensitiveFileName(name)).toBe(true);
    expect(isSensitivePath(`project/${name}`)).toBe(true);
  });

  it.each([
    '.ssh/config', 'home/.ssh/authorized_keys', '.aws/config', 'x/.gnupg/pubring.kbx', '.kube/cache/a',
    '.docker/config.json', '.config/gcloud/credentials.db', 'u/.config/gh/hosts.yml', '.azure/accessTokens.json',
  ])('flags files in credential locations: %s', (rel) => {
    expect(isSensitivePath(rel)).toBe(true);
  });

  it.each([
    '.env.example', '.env.sample', '.env.template', 'src/env.ts', 'src/credentials.ts', 'src/credentials-form.tsx',
    'src/secrets.ts', 'keys.md', 'README.md', 'docs/ssh-setup.md', 'src/aws/client.js', 'package.json', 'tsconfig.json',
  ])('does not flag %s', (rel) => {
    expect(isSensitivePath(rel)).toBe(false);
  });
});

describe('secret detection by content', () => {
  it('finds well-known secret shapes and reports kinds and lines, never values', () => {
    const text = ['const a = 1;', `aws = "${FAKE.aws}"`, FAKE.keyBlock, `token: ${FAKE.github}`].join('\n');
    const found = findSecretsInText(text);
    expect(found).toEqual([
      { kind: 'AWS access key ID', line: 2 },
      { kind: 'private key', line: 3 },
      { kind: 'GitHub token', line: 6 },
    ]);
    const described = describeSecrets(found);
    expect(described).toBe('AWS access key ID (line 2), private key (line 3), GitHub token (line 6)');
    for (const value of Object.values(FAKE)) expect(described).not.toContain(value);
  });

  it.each(Object.entries(FAKE))('recognises a fake %s', (_kind, value) => {
    expect(findSecretsInText(`x ${value} y`).length).toBeGreaterThan(0);
  });

  it('ignores ordinary code that only talks about secrets', () => {
    const code = [
      "const password = req.body.password;",
      "if (!apiKey) throw new Error('missing API key');",
      'const token = jwt.sign(payload, process.env.JWT_SECRET);',
      '// -----BEGIN PUBLIC KEY----- is fine',
      "const id = 'AKIA-not-a-key';",
    ].join('\n');
    expect(findSecretsInText(code)).toEqual([]);
  });
});

describe('redaction of sensitive values', () => {
  it('removes every recognised secret shape and whole private key blocks', () => {
    const text = `failed with ${FAKE.aws} and ${FAKE.slack}\n${FAKE.keyBlock}\nafter`;
    const out = redactSecrets(text);
    for (const value of [FAKE.aws, FAKE.slack, 'ZmFrZWZha2VmYWtl']) expect(out).not.toContain(value);
    expect(out).toContain(REDACTED);
    expect(out).toContain('after');
  });

  it.each(Object.entries(FAKE))('redacts a fake %s', (_kind, value) => {
    expect(redactSecrets(`value=${value} end`)).not.toContain(value);
  });

  it('still redacts sensitive environment values and key=value pairs', () => {
    const env = { MY_SERVICE_TOKEN: 'abcdef123456' };
    expect(redactSecrets('token abcdef123456 used', env)).toBe(`token ${REDACTED} used`);
    expect(redactSecrets('password=hunter22')).toBe(`password=${REDACTED}`);
  });
});
