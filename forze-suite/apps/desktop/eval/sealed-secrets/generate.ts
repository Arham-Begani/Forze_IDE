/**
 * Sealed Secrets evaluation corpus: renders template files into a fake repo.
 *
 * Templates hold markers like {{S:stripe:main}} where a secret belongs. Each
 * marker renders to a fake credential of that kind, drawn from a seeded
 * generator, so no real-looking token is ever committed and a run is
 * reproducible. The same kind:id renders to the same value everywhere in a
 * set, which tests that a key seen in .env is also sealed in code.
 *
 * Everything else in a template is literal, including the look-alikes (git
 * SHAs, UUIDs, integrity hashes, env references, placeholders) that must NOT
 * be sealed.
 *
 * Usage (no dependencies): node --experimental-strip-types generate.ts <set> [seed] [outDir]
 */
import { readdirSync, readFileSync, statSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MARKER_RE = /\{\{S:([a-z0-9_]+):([a-z0-9_-]+)\}\}/g;

export interface RenderedSecret {
  file: string;
  kind: string;
  id: string;
  value: string;
  /** Offsets of the secret in the rendered file text. */
  start: number;
  end: number;
  /** 1-based line of the marker in the template. */
  templateLine: number;
}

export interface RenderedCorpus {
  files: Map<string, string>;
  secrets: RenderedSecret[];
}

function hashSeed(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const DIGIT = '0123456789';
const ALNUM = UPPER + LOWER + DIGIT;
const URLSAFE = ALNUM + '-_';
const B64 = ALNUM + '+/';
const HEX = '0123456789abcdef';
const SYMBOLS = ALNUM + '!@#$%^&*(-_=+)';

function pick(r: () => number, alphabet: string, n: number): string {
  let s = '';
  for (let i = 0; i < n; i++) s += alphabet[Math.floor(r() * alphabet.length)];
  return s;
}

/** One generator per kind. Prefixes are split so this file holds no token-shaped literal. */
export const KINDS: Record<string, (r: () => number) => string> = {
  stripe: (r) => 'sk_' + 'live_' + pick(r, ALNUM, 24),
  stripe_restricted: (r) => 'rk_' + 'live_' + pick(r, ALNUM, 24),
  openai: (r) => 'sk-' + 'proj-' + pick(r, ALNUM, 48),
  anthropic: (r) => 'sk-' + 'ant-api03-' + pick(r, URLSAFE, 80),
  google: (r) => 'AI' + 'za' + pick(r, URLSAFE, 35),
  github: (r) => 'gh' + 'p_' + pick(r, ALNUM, 36),
  slack: (r) => 'xo' + 'xb-' + pick(r, DIGIT, 11) + '-' + pick(r, DIGIT, 13) + '-' + pick(r, ALNUM, 24),
  oauth: (r) => 'GOC' + 'SPX-' + pick(r, URLSAFE, 28),
  aws_key: (r) => 'AK' + 'IA' + pick(r, UPPER + DIGIT, 16),
  aws_secret: (r) => pick(r, B64, 40),
  jwt: (r) =>
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.' + pick(r, URLSAFE, 64) + '.' + pick(r, URLSAFE, 43),
  private_key: (r) => {
    const lines: string[] = [];
    for (let i = 0; i < 6; i++) lines.push(pick(r, B64, 64));
    return ['-----BEGIN RSA ' + 'PRIVATE KEY-----', ...lines, '-----END RSA ' + 'PRIVATE KEY-----'].join('\n');
  },
  twilio_sid: (r) => 'A' + 'C' + pick(r, HEX, 32),
  twilio_token: (r) => pick(r, HEX, 32),
  sendgrid: (r) => 'S' + 'G.' + pick(r, URLSAFE, 22) + '.' + pick(r, URLSAFE, 43),
  password: (r) => pick(r, SYMBOLS, 20),
  hex64: (r) => pick(r, HEX, 64),
  django: (r) => 'django-insecure-' + pick(r, SYMBOLS, 50),
  b64password: (r) => Buffer.from(pick(r, SYMBOLS, 18)).toString('base64'),
};

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

export const HERE = dirname(fileURLToPath(import.meta.url));

/** Render every template in `set` ('dev' or 'heldout'). */
export function renderCorpus(set: string, seed = 1, root = HERE): RenderedCorpus {
  const base = join(root, 'templates', set);
  const files = new Map<string, string>();
  const secrets: RenderedSecret[] = [];
  for (const abs of walk(base)) {
    const file = relative(base, abs).split('\\').join('/');
    const tpl = readFileSync(abs, 'utf8');
    let out = '';
    let cursor = 0;
    MARKER_RE.lastIndex = 0;
    for (let m; (m = MARKER_RE.exec(tpl)); ) {
      const [whole, kind, id] = m;
      const gen = KINDS[kind];
      if (!gen) throw new Error(`${set}/${file}: unknown secret kind "${kind}"`);
      const value = gen(rng(hashSeed(`${set}|${seed}|${kind}|${id}`)));
      out += tpl.slice(cursor, m.index);
      const start = out.length;
      out += value;
      cursor = m.index + whole.length;
      const templateLine = tpl.slice(0, m.index).split('\n').length;
      secrets.push({ file, kind, id, value, start, end: start + value.length, templateLine });
    }
    out += tpl.slice(cursor);
    files.set(file, out);
  }
  return { files, secrets };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [set = 'dev', seed = '1', outDir] = process.argv.slice(2);
  const corpus = renderCorpus(set, Number(seed));
  if (outDir) {
    for (const [file, text] of corpus.files) {
      const p = join(outDir, file);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, text);
    }
  }
  console.log(`${set}: ${corpus.files.size} files, ${corpus.secrets.length} secret occurrences`);
}
