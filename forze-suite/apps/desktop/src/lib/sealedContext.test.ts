import { describe, it, expect } from 'vitest';
import { SecretVault } from './sealedSecrets';
import { sealRequest, sealToolOutput, unsealForLocalUse } from './sealedContext';

const key = ['sk', 'live', 'Zq0k1bWl2P4oS9mfVq7Q3l0n7Q'].join('_');
const msg = (role: 'user' | 'assistant', content: string) => ({ id: role, role, content, createdAt: 0 });

describe('sealRequest', () => {
  it('seals system prompt and every message, leaving clean messages untouched', () => {
    const v = new SecretVault();
    const clean = msg('assistant', 'Reading the file now.');
    const r = sealRequest(v, `Project key ${key}`, [msg('user', `use ${key}`), clean]);
    expect(r.system).toBe('Project key «SECRET:STRIPE_KEY_1»');
    expect(r.messages[0].content).toBe('use «SECRET:STRIPE_KEY_1»');
    expect(r.messages[1]).toBe(clean);
    expect(r.sealed).toHaveLength(2);
    expect(r.payload).not.toContain(key);
  });

  it('keeps sealing a value once it is known, wherever it shows up', () => {
    const v = new SecretVault();
    sealToolOutput(v, `STRIPE=${key}`, '.env');
    const r = sealRequest(v, undefined, [msg('user', `the key is ${key.slice(0)}`)]);
    expect(r.messages[0].content).toBe('the key is «SECRET:STRIPE_KEY_1»');
  });
});

describe('unsealForLocalUse', () => {
  it('restores values the agent wrote back as placeholders', () => {
    const v = new SecretVault();
    sealToolOutput(v, `const k = "${key}";`, 'pay.ts');
    const r = unsealForLocalUse(v, 'new Stripe("«SECRET:STRIPE_KEY_1»")');
    expect(r.text).toBe(`new Stripe("${key}")`);
    expect(r.restored).toBe(1);
    expect(r.unknown).toEqual([]);
  });
});
