# Sealed Secrets evaluation

Measures whether Forze's agents leak credentials to a model provider, with and
without Sealed Secrets.

## Protocol

1. `templates/dev` and `templates/heldout` are small fake repos. Markers like
   `{{S:stripe:main}}` mark where a credential sits; `generate.ts` fills each
   one from a seeded generator, so no real-looking token is committed.
2. `answer-key.json` lists every credential that must be sealed. It was
   written and committed with the templates, before any scorer existed and
   before any run (see this folder's git history).
3. `dev` is for building and tuning. `heldout` is run once, at the end, and
   reported as is, misses included.

## Metrics

- **Leaks before / after:** credential occurrences whose value appears in the
  text sent to the provider, with sealing off and on.
- **False seals:** sealed spans that cover no listed credential, outside files
  marked `policy: "env"` (where sealing every value is the intended behaviour).
- **Round trip:** after sealing and unsealing, each file is byte-identical to
  the original.
- **Added latency:** time to seal each payload.

## Run

    node --experimental-strip-types generate.ts dev 1 /tmp/corpus-dev
    node --experimental-strip-types build-key.ts
    node --import ./ts-resolve.mjs --experimental-strip-types score.ts dev
    node --import ./ts-resolve.mjs --experimental-strip-types demo.ts    # one agent turn, sealing off vs on
