---
name: verify
description: Verify Console changes, collect proof artifacts, write .verify/evidence.md, and mint .verify/.verify-stamp.json before committing or stopping.
---

# Verify a Console change

Run this procedure before every `git commit` and before declaring a task done. Never edit `.verify/.verify-stamp.json` directly, never use `git commit --no-verify` or `-n`, and never weaken or skip tests to pass.

## 1. Inspect fingerprint, scope, and triggered checks

Run:

```sh
node scripts/verify-check.mjs triggers
```

Pass `--allow-gate-change` only on human-authorized gate PRs labeled `gate-change`. Record the reported `<fp12>` tree fingerprint, `SCOPE` (`runtime` or `non-runtime`), and every triggered check ID.

## 2. Run required checks and save raw proof

Create `.verify/proof/<fp12>/` and save raw command logs, E2E outputs, or screenshots there. Never save unmasked secrets or reveal screenshots.

### For `runtime` changes

Run all of the following and save proof outputs under `.verify/proof/<fp12>/`:

1. `pnpm lint`
2. `pnpm format:check`
3. `pnpm typecheck`
4. `pnpm test` — require `0 failed` and `0 skipped` (a skipped test counts as failed)
5. `pnpm probes:check`
6. Every check listed under `TRIGGERED-CHECKS` (for example `node scripts/harness-doctor.mjs check`, `node --test scripts/harness-doctor.test.mjs`, `node --test scripts/verify-check.test.mjs`, `pnpm build`, `pnpm image:build`)
7. Real-app Playwright E2E against the production Next build + Mock Platform + Mock Edge stack at `http://127.0.0.1:3100` (`pnpm test:e2e`, or `pnpm build` followed by targeted `pnpm exec playwright test ...` specs). Exercise the happy path plus at least 2 failure or edge cases, and save the raw output or screenshots in `.verify/proof/<fp12>/`.

### For `non-runtime` changes

Run every triggered check (including `node scripts/harness-doctor.mjs check` and relevant `node --test` suites when harness files changed) and save at least one non-empty proof output file under `.verify/proof/<fp12>/`.

## 3. Write `.verify/evidence.md`

Write `.verify/evidence.md` with these exact sections at column 0:

```text
TREE-FINGERPRINT: <fp12>
VERDICT: PASS
CHANGE: <one-line summary of the change>
SCOPE: runtime
TESTS: pnpm test (N passed, 0 failed, 0 skipped); ...
TRIGGERED:
- <check-id>: pass — <what was run and verified, citing .verify/proof/<fp12>/<file>>
E2E: Ran Playwright against Mock Edge at http://127.0.0.1:3100 (passed: happy path + >=2 edge cases); proof in .verify/proof/<fp12>/<file>
NOT CHECKED: <explicit boundaries not tested, e.g. live platform deployment>
VERIFIED-BY: lint, typecheck, unit, probes, e2e (fp:<fp12>)
```

Rules:

- On all `PASS` stamps (both `runtime` and `non-runtime`), `TESTS:` must explicitly state `0 failed` and `0 skipped` (e.g. `0 failed, 0 skipped` or `failed=0, skipped=0`).
- For `non-runtime` changes, set `SCOPE: non-runtime` and mention `non-runtime` plus at least one `.verify/proof/<fp12>/<file>` path in `E2E:`.
- If locked gate files changed under `--allow-gate-change`, include `gate-change` among the `VERIFIED-BY:` tokens.
- If blocked after 3 failed attempts or an external prerequisite, write a non-empty diagnostic to `.verify/NEEDS-HUMAN.md` and set `VERDICT: BLOCKED`.

## 4. Mint the stamp and commit

Run:

```sh
node scripts/verify-check.mjs stamp
node scripts/verify-check.mjs status
```

Pass `--allow-gate-change` to `stamp` only on authorized `gate-change` PRs.

When committing, end the commit message with the exact trailer line matching the minted stamp:

```text
Verified-by: <tokens> (fp:<fp12>)
```
