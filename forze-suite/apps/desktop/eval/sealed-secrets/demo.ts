/**
 * Walkthrough of one agent turn with Sealed Secrets, on the dev corpus.
 * Prints JSON: what the model would receive with sealing off and on, the
 * ledger entry, and the file the agent writes back after local unsealing.
 *
 * Usage: node --import ./ts-resolve.mjs --experimental-strip-types demo.ts
 */
import { renderCorpus } from './generate.ts';
import { SecretVault } from '../../src/lib/sealedSecrets.ts';
import { sealRequest, unsealForLocalUse } from '../../src/lib/sealedContext.ts';

const { files } = renderCorpus('dev', 1);
const read = (f: string) => {
  const t = files.get(f);
  if (t === undefined) throw new Error(`missing ${f}`);
  return t;
};

const vault = new SecretVault();
const system = 'You are Forze Builder. Use the tools to read and edit the workspace.';
const user = 'The refund call fails in production. Read src/lib/stripe.ts and config/deploy.yml and fix it.';
const toolText = (f: string, t: string) => `<file path="${f}">\n${t}</file>`;

const unsealedPayload = [system, user, toolText('src/lib/stripe.ts', read('src/lib/stripe.ts')), toolText('config/deploy.yml', read('config/deploy.yml'))].join('\n');

// What the read_file tool hands back: sealed with its path known, so the ledger can say where each value was.
const s1 = vault.seal(read('src/lib/stripe.ts'), 'src/lib/stripe.ts');
const s2 = vault.seal(read('config/deploy.yml'), 'config/deploy.yml');
const stripeSealed = s1.text;
const deploySealed = s2.text;
const req = sealRequest(vault, system, [
  { id: '1', role: 'user', content: user, createdAt: 0 },
  { id: '2', role: 'user', content: toolText('src/lib/stripe.ts', stripeSealed), createdAt: 0 },
  { id: '3', role: 'user', content: toolText('config/deploy.yml', deploySealed), createdAt: 0 },
]);
const sealedItems = [...new Set((req.payload.match(/«SECRET:[A-Z0-9_]+»/g) ?? []))];
const entry = vault.record('anthropic', req.payload, [...s1.sealed, ...s2.sealed, ...req.sealed]);

// The model's fix: move the hard-coded key out of the source and into .env.local.
// It only ever saw the placeholder, so that is what it writes.
const stripePh = (stripeSealed.match(/«SECRET:[A-Z0-9_]+»/) ?? [''])[0];
const modelWrites = {
  'src/lib/stripe.ts': stripeSealed
    .replace("// TODO: remove the fallback before launch\n", '')
    .replace(/const key = process\.env\.STRIPE_SECRET_KEY \?\? '[^']+';/, "const key = process.env.STRIPE_SECRET_KEY;\nif (!key) throw new Error('STRIPE_SECRET_KEY is not set');"),
  '.env.local': `STRIPE_SECRET_KEY=${stripePh}\n`,
};
// write_file unseals locally, just before the bytes hit the disk.
const written = Object.fromEntries(Object.entries(modelWrites).map(([f, t]) => [f, unsealForLocalUse(vault, t)]));
const originalKey = (read('src/lib/stripe.ts').match(/'(sk_live_[^']+)'/) ?? ['', ''])[1];

const secretsInPayload = (p: string) => [...vault['byValue'].keys()].filter((v) => p.includes(v)).length;

console.log(JSON.stringify({
  files: { 'src/lib/stripe.ts': read('src/lib/stripe.ts'), 'config/deploy.yml': read('config/deploy.yml') },
  off: { payload: unsealedPayload, bytes: Buffer.byteLength(unsealedPayload), secrets: secretsInPayload(unsealedPayload) },
  on: { payload: req.payload, bytes: Buffer.byteLength(req.payload), secrets: secretsInPayload(req.payload), placeholders: sealedItems },
  ledger: entry,
  stripePlaceholder: stripePh,
  modelWrites,
  written: Object.fromEntries(Object.entries(written).map(([f, r]) => [f, r.text])),
  restored: Object.values(written).reduce((n, r) => n + r.restored, 0),
  envMatchesOriginal: written['.env.local'].text === `STRIPE_SECRET_KEY=${originalKey}\n`,
  vaultSize: vault.size,
}, null, 2));
