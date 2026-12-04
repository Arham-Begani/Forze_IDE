/**
 * Writes answer-key.json from the templates. The key is committed, with the
 * templates, before any scorer exists or any run is made, so the expected
 * answers can't be shaped by results.
 *
 * Usage: node --experimental-strip-types build-key.ts
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderCorpus, HERE } from './generate.ts';

const ENV_FILE_RE = /(?:^|\/)\.env(?:\.[A-Za-z0-9_-]+)?$/;
const key: Record<string, unknown> = {
  version: 1,
  note: 'Each entry must be sealed in the outbound payload. Any other sealed span is a false seal, except in files with policy "env", where every value may be sealed.',
  sets: {},
};
for (const set of ['dev', 'heldout']) {
  const { files, secrets } = renderCorpus(set, 1);
  const out: Record<string, { policy?: string; secrets: { line: number; kind: string; id: string }[] }> = {};
  for (const file of files.keys()) {
    out[file] = {
      ...(ENV_FILE_RE.test(file) ? { policy: 'env' } : {}),
      secrets: secrets
        .filter((s) => s.file === file)
        .map(({ templateLine, kind, id }) => ({ line: templateLine, kind, id })),
    };
  }
  (key.sets as Record<string, unknown>)[set] = out;
}
writeFileSync(join(HERE, 'answer-key.json'), JSON.stringify(key, null, 2) + '\n');
console.log('answer-key.json written');
