# Results

Run on 11 Dec 2026, Node 22, seed 1. Seal time varies between runs on a shared machine; both sets stay under 1 ms per KB. The held-out set was run once and is reported as is.

| Set | Credentials sealed | Leaks off → on | False seals | Round trip | Seal time |
|---|---|---|---|---|---|
| dev (tuning) | 18 / 18 | 18 → 0 | 0 | 10 / 10 files | ~0.96 ms/KB |
| held-out (run once) | 16 / 17 | 17 → 1 | 0 | 11 / 11 files | 0.5–0.8 ms/KB |

Held-out miss: a database password in `infra/prod.tfvars` (`password = "..."` in a Terraform variables file). `.tfvars` is not treated as an env-style file, and the value is a plain word-and-digits password below the entropy cut-off. Left unfixed here so the held-out number stays honest.
