# Console agent configuration

Keep the shared rules, skills with their attachments, role bodies, hook policies and verification configs here. The manifest registers each capability. Edit its source and run these commands from the root of this checkout.

```sh
node scripts/harness-doctor.mjs sync
node scripts/harness-doctor.mjs check
node --test scripts/harness-doctor.test.mjs
node --test scripts/verify-check.test.mjs
```

`check --host claude|codex|antigravity` checks the common source and one client's adapters. `rules <path> ...` prints the path and full text of every matching rule, including for files being planned. Run this lookup explicitly in headless Antigravity sessions. A role that only accepts exact file reads can ask its caller to supply the results.

`sync` repairs registered output. Review unexpected files and hooks before reconciling them. Claude settings outside the hook registry remain local to that client. On Windows Git records executable bits in the index. Follow a reported `git add --chmod` instruction for tracked executable skill attachments.

## Skills and verification gates

- [`verify`](./skills/verify/SKILL.md): runs tiered Console checks, collects proof under `.verify/proof/<fp12>/`, writes `.verify/evidence.md`, and mints `.verify/.verify-stamp.json` via `node scripts/verify-check.mjs`.
- [`review`](./skills/review/SKILL.md): collects the committed diff, `git log` (including `Verified-by:` trailers) and matching path rules for an independent `reviewer` pass before opening a PR.

`scripts/verify-check.mjs` drives verification state across all three hosts:

- `node scripts/verify-check.mjs triggers [--allow-gate-change] [--base <ref>]` prints the current `<fp12>` tree fingerprint, diff scope (`runtime` or `non-runtime`), and triggered checks from `.harness/verify/checks.json`.
- `node scripts/verify-check.mjs stamp [--allow-gate-change] [--base <ref>]` validates `.verify/evidence.md` and `.verify/proof/<fp12>/`, scans for leaked secrets, and mints `.verify/.verify-stamp.json`.
- `node scripts/verify-check.mjs status` verifies that `.verify/.verify-stamp.json`, `.verify/evidence.md` and proof artifacts still match the live working tree `<fp12>`.

`PreToolUse` (`.harness/hooks/pre-tool-gate.mjs`) and `Stop` (`.harness/hooks/stop-gate.mjs`) enforce `.harness/verify/gate.json` (`enforce`, `observe` or `off`) across Claude Code, Codex and Antigravity. `PreToolUse` blocks direct edits to `.verify/.verify-stamp.json`, `--no-verify` commits, and commits without a fresh passing stamp and matching `Verified-by:` trailer. `Stop` blocks finishing with unverified tree edits (up to 3 attempts before escalating to `.verify/NEEDS-HUMAN.md`).

Intentional changes to locked gate files (`.harness/verify/**`, `.harness/hooks/**`, `.harness/skills/verify/**`, `scripts/verify-check.mjs`, `scripts/harness-doctor.mjs`, hook registries and `.github/workflows/gate-change.yml`) require explicit human approval, `--allow-gate-change` during verification, and the `gate-change` PR label enforced by CI.

The Codex role hook (`.harness/hooks/codex-readonly.mjs`) reads the native `agent_type` and tool name. It declines calls outside the file-read/search capabilities for Console triage and review. Trust the project hook through the normal client flow. Supply evidence directly when a restricted client has no native file tool.

Claude reads shared `.claude/settings.json` from the primary working directory. A bare session started under a worktree subdirectory can load the root guide and still miss the startup hook. Start a fresh session at the root printed by `git rev-parse --show-toplevel`, or use `claude --settings "<absolute-worktree-root>/.claude/settings.json"` and look for the independent receipt. [Claude project settings](https://code.claude.com/docs/en/settings#project-settings)

When upgrading a client, start a fresh session using a clean temporary worktree and observe the hook response separately from the root guide. Invoke the `verify` and `review` skills, start a named child, check its model and tools, and inspect a representative file with matching rules. In a scratch checkout change one adapter and confirm a new session names it. Keep actual CLI results separate from offline protocol replay.
