/**
 * Sealed Secrets: an outbound context firewall for Forze's agents.
 *
 * Agents read files and send them to a model provider. Before any of that text
 * leaves the machine, `SecretVault.seal` swaps every credential it finds for a
 * stable placeholder such as `«SECRET:STRIPE_KEY_1»`. The real value stays in
 * this process's memory. When an agent writes a file, `unseal` puts the real
 * values back locally, so the code still works and the model never saw them.
 *
 * Detection layers, most specific first:
 *  1. The shared credential rules in `secretRules.ts` (the same ones Commit
 *     Guard blocks on), so "what blocks a commit" and "what never leaves the
 *     machine" can't drift apart.
 *  2. Private key blocks, sealed whole from BEGIN to END.
 *  3. Values in env-style files (`.env`, `.env.local`, ...): every non-empty
 *     value is sealed, because a model never needs a real env value.
 *  4. Secret-named assignments (`apiKey = "…"`, `DB_PASSWORD: …`) whose value
 *     looks random enough (length and Shannon entropy).
 * Once a value is known, every later occurrence of it is sealed too, even in a
 * file where no rule would have fired.
 *
 * Pure TypeScript with no Tauri or React imports, so it runs in unit tests and
 * in the evaluation scorer unchanged.
 */
import { SECRET_RULES } from './secretRules';

export interface SealedItem {
  placeholder: string;
  kind: string;
  /** File the value was first found in, or null for raw text. */
  file: string | null;
  /** 1-based line where it was found in this payload. */
  line: number;
}

export interface SealResult {
  text: string;
  /** One entry per sealed occurrence in this payload (never the value). */
  sealed: SealedItem[];
}

export interface UnsealResult {
  text: string;
  /** Placeholders that were restored to their real values. */
  restored: string[];
  /** Placeholder-shaped tokens this vault never issued (left untouched). */
  unknown: string[];
}

export interface LedgerEntry {
  at: number;
  provider: string;
  bytesSent: number;
  sealed: Omit<SealedItem, 'placeholder'>[];
}

const OPEN = '«';
const CLOSE = '»';
export const PLACEHOLDER_RE = /«SECRET:([A-Z0-9_]+)»/g;

/** Rule name → short placeholder kind. Unlisted block rules become GENERIC_KEY. */
const KIND_BY_RULE: Record<string, string> = {
  'Google / Gemini API key': 'GOOGLE_KEY',
  'Anthropic API key': 'ANTHROPIC_KEY',
  'OpenAI API key': 'OPENAI_KEY',
  'Stripe secret key': 'STRIPE_KEY',
  'Stripe restricted key': 'STRIPE_KEY',
  'GitHub token': 'GITHUB_TOKEN',
  'Slack token': 'SLACK_TOKEN',
  'Google OAuth client secret': 'OAUTH_SECRET',
  'AWS access key id': 'AWS_KEY',
  'Supabase / JWT service token': 'JWT',
  'Twilio account SID': 'TWILIO_SID',
  'SendGrid API key': 'SENDGRID_KEY',
};

const PRIVATE_KEY_RE =
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP |ENCRYPTED )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH |DSA |PGP |ENCRYPTED )?PRIVATE KEY-----/g;

const SECRET_NAME =
  /(?:api[_-]?key|apikey|secret|passw(?:or)?d|pwd|access[_-]?token|auth[_-]?token|refresh[_-]?token|bearer|private[_-]?key|client[_-]?secret|credential|signing[_-]?key|webhook[_-]?secret|dsn|connection[_-]?string|token)/i;

/** `name = "value"`, `name: 'value'`, `NAME=value`, `"name": "value"`. */
const ASSIGNMENT_RE =
  /([A-Za-z_][A-Za-z0-9_.-]*)["']?\s*(?:=|:)\s*(["'`]?)([^\s"'`,;]{12,})\2/g;

const ENV_FILE_RE = /(?:^|[\\/])\.env(?:\.[A-Za-z0-9_-]+)?$/;
const ENV_LINE_RE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/;

/** Values that are never secrets even under a secret-sounding name. */
function isObviouslyPublic(value: string): boolean {
  if (value.includes(OPEN) || value.includes(CLOSE)) return true; // already sealed
  if (/^(?:sha1|sha256|sha384|sha512)-/.test(value)) return true; // SRI / lockfile hashes
  if (/^(?:https?:)?\/\//.test(value) && !/@/.test(value)) return true; // URL with no userinfo
  if (/^\$\{?[A-Z_][A-Z0-9_]*\}?$/.test(value)) return true; // ${ENV_VAR} reference
  if (/^process\.env\./.test(value) || /^import\.meta\.env\./.test(value)) return true;
  if (/^(?:true|false|null|undefined|none|changeme|your[-_].*|<.*>|x{6,}|\*{6,})$/i.test(value)) return true;
  return false;
}

/** Shannon entropy in bits per character. */
export function entropy(s: string): number {
  if (!s) return 0;
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/** Random-looking enough to be a credential rather than a word or an id. */
export function looksRandom(value: string): boolean {
  if (value.length < 16) return false;
  if (!/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) return false;
  // Plain hex (git SHAs, hashes) and UUIDs top out near 4 bits/char; real
  // keys drawn from 60+ symbols sit well above.
  // A secret-shaped name already vouches for intent, so a long hex value
  // there (an HMAC key, a 32-hex auth token) counts; short SHAs don't.
  if (/^[0-9a-f-]+$/i.test(value)) return value.replace(/-/g, '').length >= 32 && entropy(value) >= 3.3;
  return entropy(value) >= 3.6;
}

function lineOf(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

interface Hit {
  start: number;
  end: number;
  value: string;
  kind: string;
}

export class SecretVault {
  private byValue = new Map<string, string>();
  private byPlaceholder = new Map<string, string>();
  private counters = new Map<string, number>();
  readonly ledger: LedgerEntry[] = [];

  /** Number of distinct secret values this vault holds. */
  get size(): number {
    return this.byValue.size;
  }

  private placeholderFor(value: string, kind: string): string {
    const existing = this.byValue.get(value);
    if (existing) return existing;
    const n = (this.counters.get(kind) ?? 0) + 1;
    this.counters.set(kind, n);
    const ph = `${OPEN}SECRET:${kind}_${n}${CLOSE}`;
    this.byValue.set(value, ph);
    this.byPlaceholder.set(ph, value);
    return ph;
  }

  /** Find every secret span in `text`. Overlaps resolve to the earliest, longest hit. */
  private detect(text: string, file: string | null): Hit[] {
    const hits: Hit[] = [];

    PRIVATE_KEY_RE.lastIndex = 0;
    for (let m; (m = PRIVATE_KEY_RE.exec(text)); ) {
      hits.push({ start: m.index, end: m.index + m[0].length, value: m[0], kind: 'PRIVATE_KEY' });
    }

    for (const rule of SECRET_RULES) {
      if (rule.severity !== 'block' || rule.name === 'Private key block') continue;
      const re = new RegExp(rule.pattern.source, rule.pattern.flags.includes('g') ? rule.pattern.flags : rule.pattern.flags + 'g');
      for (let m; (m = re.exec(text)); ) {
        hits.push({
          start: m.index,
          end: m.index + m[0].length,
          value: m[0],
          kind: KIND_BY_RULE[rule.name] ?? 'GENERIC_KEY',
        });
      }
    }

    if (file && ENV_FILE_RE.test(file)) {
      let offset = 0;
      for (const raw of text.split('\n')) {
        const m = ENV_LINE_RE.exec(raw);
        if (m && !raw.trimStart().startsWith('#')) {
          let value = m[2].trim();
          let lead = raw.indexOf(m[2]) + (m[2].length - m[2].trimStart().length);
          const q = value[0];
          if ((q === '"' || q === "'") && value.endsWith(q) && value.length >= 2) {
            value = value.slice(1, -1);
            lead += 1;
          } else {
            const hash = value.search(/\s+#/);
            if (hash >= 0) value = value.slice(0, hash);
          }
          if (value && !isObviouslyPublic(value)) {
            hits.push({ start: offset + lead, end: offset + lead + value.length, value, kind: 'ENV_VALUE' });
          }
        }
        offset += raw.length + 1;
      }
    }

    ASSIGNMENT_RE.lastIndex = 0;
    for (let m; (m = ASSIGNMENT_RE.exec(text)); ) {
      const [, name, , value] = m;
      if (!SECRET_NAME.test(name) || isObviouslyPublic(value) || !looksRandom(value)) continue;
      const start = m.index + m[0].lastIndexOf(value);
      hits.push({ start, end: start + value.length, value, kind: 'GENERIC_SECRET' });
    }

    // Any value sealed earlier (in this or another payload) is sealed wherever it appears.
    for (const value of this.byValue.keys()) {
      for (let i = text.indexOf(value); i >= 0; i = text.indexOf(value, i + value.length)) {
        hits.push({ start: i, end: i + value.length, value, kind: 'KNOWN' });
      }
    }

    hits.sort((a, b) => a.start - b.start || b.end - a.end);
    const kept: Hit[] = [];
    for (const h of hits) {
      const last = kept[kept.length - 1];
      if (last && h.start < last.end) continue;
      kept.push(h);
    }
    return kept;
  }

  /** Replace every secret in `text` with its placeholder. */
  seal(text: string, file: string | null = null): SealResult {
    const hits = this.detect(text, file);
    if (hits.length === 0) return { text, sealed: [] };
    const sealed: SealedItem[] = [];
    let out = '';
    let cursor = 0;
    for (const h of hits) {
      const kind =
        h.kind === 'KNOWN'
          ? (this.byValue.get(h.value) ?? '').replace(/^«SECRET:|_\d+»$/g, '')
          : h.kind;
      const placeholder = this.placeholderFor(h.value, kind);
      out += text.slice(cursor, h.start) + placeholder;
      cursor = h.end;
      sealed.push({ placeholder, kind, file, line: lineOf(text, h.start) });
    }
    out += text.slice(cursor);
    return { text: out, sealed };
  }

  /** Put real values back for every placeholder this vault issued. */
  unseal(text: string): UnsealResult {
    const restored: string[] = [];
    const unknown: string[] = [];
    const out = text.replace(PLACEHOLDER_RE, (ph) => {
      const value = this.byPlaceholder.get(ph);
      if (value === undefined) {
        unknown.push(ph);
        return ph;
      }
      restored.push(ph);
      return value;
    });
    return { text: out, restored, unknown };
  }

  /** Whether `text` still contains any value this vault has sealed. */
  leaks(text: string): boolean {
    for (const value of this.byValue.keys()) if (text.includes(value)) return true;
    return false;
  }

  /** Record one outbound call: who it went to, how big it was, what was sealed. */
  record(provider: string, payload: string, sealed: SealedItem[]): LedgerEntry {
    const entry: LedgerEntry = {
      at: Date.now(),
      provider,
      bytesSent: new TextEncoder().encode(payload).length,
      sealed: sealed.map(({ kind, file, line }) => ({ kind, file, line })),
    };
    this.ledger.push(entry);
    return entry;
  }

  /** Forget every value (e.g. when the workspace closes). */
  clear(): void {
    this.byValue.clear();
    this.byPlaceholder.clear();
    this.counters.clear();
    this.ledger.length = 0;
  }
}
