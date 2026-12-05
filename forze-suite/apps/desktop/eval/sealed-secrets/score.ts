/**
 * Scores SecretVault against the frozen answer key.
 *
 * For each file in a set: render it, seal it as an agent read would, and check
 *  - leaks: listed credentials whose value is still in the sealed text,
 *  - false seals: sealed spans covering no listed credential (outside policy "env" files),
 *  - round trip: unseal(seal(x)) === x,
 *  - time to seal.
 * Also reports the "before" leak count (sealing off: every listed credential is sent).
 *
 * Usage: node --experimental-strip-types score.ts <dev|heldout> [--json]
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { renderCorpus, HERE } from './generate.ts';
import { SecretVault, PLACEHOLDER_RE } from '../../src/lib/sealedSecrets.ts';

interface KeyFile { policy?: string; secrets: { line: number; kind: string; id: string }[] }

export function score(set: string) {
  const key = JSON.parse(readFileSync(join(HERE, 'answer-key.json'), 'utf8')).sets[set] as Record<string, KeyFile>;
  const { files, secrets } = renderCorpus(set, 1);
  const vault = new SecretVault();
  const leaks: { file: string; kind: string; id: string }[] = [];
  const falseSeals: { file: string; line: number; kind: string }[] = [];
  const roundTripFailures: string[] = [];
  let sealMs = 0;
  let bytes = 0;

  // Agents read files in path order; one vault per workspace session.
  for (const [file, text] of files) {
    const expected = key[file];
    if (!expected) throw new Error(`answer key has no entry for ${file}`);
    const t0 = performance.now();
    const sealed = vault.seal(text, file);
    sealMs += performance.now() - t0;
    bytes += text.length;

    for (const s of secrets.filter((x) => x.file === file)) {
      if (sealed.text.includes(s.value)) leaks.push({ file, kind: s.kind, id: s.id });
    }

    if (expected.policy !== 'env') {
      // Map each placeholder back to its value and check it is (part of) a listed credential.
      const listed = secrets.filter((x) => x.file === file).map((x) => x.value);
      const seen = new Set<string>();
      for (const item of sealed.sealed) {
        const value = vault.unseal(item.placeholder).text;
        const ok = listed.some((v) => v.includes(value) || value.includes(v));
        const tag = `${item.placeholder}@${item.line}`;
        if (!ok && !seen.has(tag)) falseSeals.push({ file, line: item.line, kind: item.kind });
        seen.add(tag);
      }
    }

    if (vault.unseal(sealed.text).text !== text) roundTripFailures.push(file);
    PLACEHOLDER_RE.lastIndex = 0;
  }

  const total = secrets.length;
  return {
    set,
    files: files.size,
    credentials: total,
    leaksBefore: total,
    leaksAfter: leaks.length,
    caught: total - leaks.length,
    falseSeals: falseSeals.length,
    roundTripOk: files.size - roundTripFailures.length,
    sealMsPerKB: +(sealMs / (bytes / 1024)).toFixed(3),
    detail: { leaks, falseSeals, roundTripFailures },
  };
}

if (process.argv[1]?.endsWith('score.ts')) {
  const set = process.argv[2] ?? 'dev';
  const r = score(set);
  if (process.argv.includes('--json')) console.log(JSON.stringify(r, null, 2));
  else {
    console.log(`${r.set}: ${r.caught}/${r.credentials} credentials sealed (leaks ${r.leaksBefore} -> ${r.leaksAfter}), ` +
      `${r.falseSeals} false seals, round trip ${r.roundTripOk}/${r.files} files, ${r.sealMsPerKB} ms/KB`);
    for (const l of r.detail.leaks) console.log(`  LEAK ${l.file} ${l.kind}:${l.id}`);
    for (const f of r.detail.falseSeals) console.log(`  FALSE ${f.file}:${f.line} ${f.kind}`);
    for (const f of r.detail.roundTripFailures) console.log(`  ROUNDTRIP ${f}`);
  }
}
