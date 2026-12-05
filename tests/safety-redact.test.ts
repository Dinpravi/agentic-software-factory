import { describe, expect, it } from 'vitest';
import { REDACTED, redactSecrets, sensitiveEnvValues } from '../src/safety/redact.js';

describe('redactSecrets', () => {
  it('removes values of sensitive environment variables wherever they appear', () => {
    const env = { ANTHROPIC_API_KEY: 'abc123secretvalue', MY_TOKEN: 'tok-999999', HOME: '/Users/someone' };
    expect(redactSecrets('key abc123secretvalue and tok-999999 at /Users/someone', env)).toBe(
      `key ${REDACTED} and ${REDACTED} at /Users/someone`,
    );
  });

  it.each([
    ['an Anthropic key', 'failed with sk-ant-api03-AbCdEf123456_-xyz', 'sk-ant-api03'],
    ['a bearer token', 'Authorization: Bearer eyJhbGciOi.payload.sig', 'eyJhbGciOi'],
    ['api_key=', 'url?api_key=0123456789abcdef&x=1', '0123456789abcdef'],
    ['a JSON password', '{"password": "hunter2hunter2"}', 'hunter2'],
    ['token:', 'token: ghp_abcdefghijkl', 'ghp_abcdefghijkl'],
  ])('removes %s even without the environment', (_label, text, secret) => {
    const out = redactSecrets(text);
    expect(out).not.toContain(secret);
    expect(out).toContain(REDACTED);
  });

  it('leaves ordinary text alone', () => {
    const text = 'Claude Code exited with code 1: network unreachable (see docs/token-usage.md)';
    expect(redactSecrets(text, { PATH: '/usr/bin' })).toBe(text);
  });

  it('ignores short or non-sensitive environment values', () => {
    expect(sensitiveEnvValues({ DEBUG_TOKEN: '1', SECRET_FLAG: 'true', PATH: '/usr/bin:/bin', API_KEY: 'longenough' })).toEqual(['longenough']);
  });

  it('replaces a longer secret whole when it contains a shorter one', () => {
    const env = { A_KEY: 'abcdef', B_KEY: 'abcdefghij' };
    expect(redactSecrets('x abcdefghij y', env)).toBe(`x ${REDACTED} y`);
  });

  it('treats regex characters in secrets literally', () => {
    expect(redactSecrets('p: a+b*c(d)$', { DB_PASSWORD: 'a+b*c(d)$' })).toBe(`p: ${REDACTED}`);
  });
});
