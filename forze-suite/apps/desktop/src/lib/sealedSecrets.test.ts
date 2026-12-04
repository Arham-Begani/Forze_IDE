import { describe, it, expect } from 'vitest';
import { SecretVault, entropy, looksRandom } from './sealedSecrets';

// Fake credentials are assembled at runtime so no literal key-shaped string is
// committed (keeps secret scanners quiet and makes the intent obvious).
const ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
/** Deterministic random-looking string (mulberry32), so tests never change. */
function fake(prefix: string, len: number, seed = 1): string {
  let a = seed >>> 0;
  let s = '';
  for (let i = 0; i < len; i++) {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    s += ALPHA[((t ^ (t >>> 14)) >>> 0) % ALPHA.length];
  }
  return prefix + s;
}

const STRIPE = fake('sk_' + 'live_', 24);
const GITHUB = fake('gh' + 'p_', 36, 2);
const AWS = 'AKIA' + 'Q7XK2M9P4R8T1VZ3';
const PEM = [
  '-----BEGIN ' + 'PRIVATE KEY-----',
  fake('', 64, 3),
  fake('', 64, 4),
  '-----END ' + 'PRIVATE KEY-----',
].join('\n');

describe('SecretVault.seal', () => {
  it('replaces a rule-matched key with a stable placeholder', () => {
    const v = new SecretVault();
    const src = `const stripe = new Stripe("${STRIPE}");`;
    const r = v.seal(src, 'src/pay.ts');
    expect(r.text).toBe('const stripe = new Stripe("«SECRET:STRIPE_KEY_1»");');
    expect(r.sealed).toEqual([
      { placeholder: '«SECRET:STRIPE_KEY_1»', kind: 'STRIPE_KEY', file: 'src/pay.ts', line: 1 },
    ]);
    expect(v.leaks(r.text)).toBe(false);
  });

  it('gives the same value the same placeholder across payloads', () => {
    const v = new SecretVault();
    const a = v.seal(`token: ${GITHUB}`, 'a.yml');
    const b = v.seal(`echo ${GITHUB}`, 'b.sh');
    expect(a.sealed[0].placeholder).toBe('«SECRET:GITHUB_TOKEN_1»');
    expect(b.sealed[0].placeholder).toBe('«SECRET:GITHUB_TOKEN_1»');
    expect(v.size).toBe(1);
  });

  it('numbers different values of one kind separately', () => {
    const v = new SecretVault();
    const other = fake('sk_' + 'test_', 24, 9);
    const r = v.seal(`${STRIPE}\n${other}`);
    expect(r.text).toBe('«SECRET:STRIPE_KEY_1»\n«SECRET:STRIPE_KEY_2»');
    expect(r.sealed.map((s) => s.line)).toEqual([1, 2]);
  });

  it('seals a whole private key block', () => {
    const v = new SecretVault();
    const r = v.seal(`const key = \`${PEM}\`;`, 'keys.ts');
    expect(r.text).toBe('const key = `«SECRET:PRIVATE_KEY_1»`;');
    expect(v.leaks(r.text)).toBe(false);
  });

  it('seals every value in an env file but keeps names and comments', () => {
    const v = new SecretVault();
    const env = [
      '# local settings',
      'DATABASE_URL=postgres://app:hunter2hunter2@db:5432/app',
      'FEATURE_FLAG=true',
      'SESSION_SECRET="correct horse battery staple"',
      `AWS_ACCESS_KEY_ID=${AWS}`,
      'EMPTY=',
    ].join('\n');
    const r = v.seal(env, '.env.local');
    expect(r.text).toBe(
      [
        '# local settings',
        'DATABASE_URL=«SECRET:ENV_VALUE_1»',
        'FEATURE_FLAG=true',
        'SESSION_SECRET="«SECRET:ENV_VALUE_2»"',
        'AWS_ACCESS_KEY_ID=«SECRET:AWS_KEY_1»',
        'EMPTY=',
      ].join('\n'),
    );
  });

  it('seals random-looking values assigned to secret-named variables', () => {
    const v = new SecretVault();
    const val = fake('', 32, 5);
    const r = v.seal(`const webhookSecret = '${val}';`, 'hook.ts');
    expect(r.text).toBe("const webhookSecret = '«SECRET:GENERIC_SECRET_1»';");
  });

  it('leaves ids, hashes, env references and plain words alone', () => {
    const v = new SecretVault();
    const clean = [
      'const commit = "7885cd3a1f0e9b2c4d6e8f0a1b3c5d7e9f1a2b3c";',
      'const id = "3f2504e0-4f89-11d3-9a0c-0305e82c3301";',
      'apiKey: process.env.STRIPE_KEY,',
      'const password = "changeme";',
      'const tokenizerName = "wordpiece-uncased";',
      '"integrity": "sha512-Zq0k1bWl2P4oS9m+fVq7Q3l0n7Qz8j4n6V5p3f1c2b8a9d0e1f2a3b4c5d6e7f8==",',
    ].join('\n');
    const r = v.seal(clean, 'src/clean.ts');
    expect(r.sealed).toEqual([]);
    expect(r.text).toBe(clean);
  });
});

describe('SecretVault.unseal', () => {
  it('restores real values in text the model wrote', () => {
    const v = new SecretVault();
    const { text } = v.seal(`STRIPE_KEY=${STRIPE}`, '.env');
    expect(text).toBe('STRIPE_KEY=«SECRET:STRIPE_KEY_1»');
    const modelWrote = 'export const stripe = new Stripe("«SECRET:STRIPE_KEY_1»", { apiVersion: "2024-06-20" });';
    const r = v.unseal(modelWrote);
    expect(r.text).toBe(`export const stripe = new Stripe("${STRIPE}", { apiVersion: "2024-06-20" });`);
    expect(r.restored).toEqual(['«SECRET:STRIPE_KEY_1»']);
    expect(r.unknown).toEqual([]);
  });

  it('round-trips byte for byte', () => {
    const v = new SecretVault();
    const original = `a=${STRIPE}\nb=${GITHUB}\n${PEM}\n`;
    const sealed = v.seal(original, 'config.txt').text;
    expect(v.leaks(sealed)).toBe(false);
    expect(v.unseal(sealed).text).toBe(original);
  });

  it('leaves placeholders it never issued untouched and reports them', () => {
    const v = new SecretVault();
    const r = v.unseal('key = "«SECRET:OPENAI_KEY_9»"');
    expect(r.text).toBe('key = "«SECRET:OPENAI_KEY_9»"');
    expect(r.unknown).toEqual(['«SECRET:OPENAI_KEY_9»']);
  });
});

describe('ledger', () => {
  it('records provider, size and what was sealed, never the value', () => {
    const v = new SecretVault();
    const r = v.seal(`k=${STRIPE}`, 'a.ts');
    const entry = v.record('gemini', r.text, r.sealed);
    expect(entry.provider).toBe('gemini');
    expect(entry.bytesSent).toBe(new TextEncoder().encode(r.text).length);
    expect(entry.sealed).toEqual([{ kind: 'STRIPE_KEY', file: 'a.ts', line: 1 }]);
    expect(JSON.stringify(v.ledger)).not.toContain(STRIPE);
  });
});

describe('entropy helpers', () => {
  it('ranks random keys above words and hex ids', () => {
    expect(entropy('aaaa')).toBe(0);
    expect(looksRandom(fake('', 32, 6))).toBe(true);
    expect(looksRandom('passwordpassword1')).toBe(false);
    expect(looksRandom('7885cd3a1f0e9b2c4d6e')).toBe(false);
  });
});
