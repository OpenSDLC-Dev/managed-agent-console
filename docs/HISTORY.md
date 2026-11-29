# History

One entry per archived plan: what it delivered, and what **running** it proved or broke — the part
no diff records. The decisions and their rejected alternatives stay in the plan files linked here;
a change's narrative is in [CHANGELOG.md](../CHANGELOG.md) and [docs/changelog/](./changelog/).

## Plan 15 — Reported session costs and budgets

The [browser regression](../test/e2e/session-cost.spec.ts) compares the directory, Quickview and detail against one session observation, then opens a child thread with a different cost and reloads its URL. The [read contract](./plan/15_session-cost-budget.md) covers missing observations and the shared scope of the budget.

## Plan 14 — Sessions list and transcript

The [directory regression](../test/e2e/session-filters.spec.ts) restores a copied second page through all three detail entry points and checks creator selection against rows on different pages. The [reference comparison](./design-reference.md#sessions-directory--checked-2026-11-29) records the current columns.

The [Sessions plan](./plan/14_sessions-parity.md) couples URL-backed pagination with the status filter. The browser fixtures reproduce omitted archived sessions and a lost cursor on reload, including an explicit all-time date filter. A result arriving after a second user message still opens under its original tool in Quickview and the full transcript. The Tools view measures call-to-result and approval intervals wherever the log supplies both timestamps. [Regression coverage](../test/e2e/session-inspector.spec.ts)

## Plan 13 — Usage navigation and select controls

The [Usage controls plan](./plan/13_usage-selects.md) covers the sidebar and shared dropdowns. A selected historical model ID pushed a 390px page to 1490px even though its filter fit the viewport. The [browser regression](../test/e2e/select-spacing.spec.ts) measures both the page and the open option, and checks that a keyboard-selected range survives a reload.

## Plan 12 — Console color audit

The [signed-in comparison](./plan/12_console-color.md) found neutral resource shortcuts and unhighlighted YAML on the previous build. Browser regressions now compare legend swatches to the painted bars and verify the edited source, clipboard, native scrolling and forced-color fallback. Local gateway fixtures exercise both themes without a model request.

## Plan 11 — Portable agent harness acceptance

Windows Claude Code, Codex CLI and Linux Antigravity CLI discovered project skills and dispatched a named reviewer against isolated loopback endpoints. The parent and child used the same model and reasoning settings. Untrusted Codex hooks produced no startup receipt, and the trusted project guard refused a write from triage. A fresh Antigravity session named the damaged adapter. A plain Claude subdirectory launch required the root settings file to deliver the receipt. [Acceptance evidence](https://github.com/OpenSDLC-Dev/managed-agent-console/pull/289)

## Platform plan 73 Playground acceptance

On 2026-11-20, Chrome signed in through the real native HTTP stack. The
unmatched OIDC user started without Playground access. A local user ran a
Messages prompt after an admin granted access in Members. The fixture sent
text over SSE and the browser stopped an open response. Withdrawing access
refused new requests. The same browser session could not read Agents or
gateway administration. The gateway fixture made no vendor call.

## Platform plan 69 native-only Console acceptance

[PR #261](https://github.com/OpenSDLC-Dev/managed-agent-console/pull/261) published
the Console image from revision `8158c6a`. The [platform deployment](https://github.com/OpenSDLC-Dev/managed-agent-platform/actions/runs/44195903669)
served that image through the staging HTTPS edge. The owner signed in again
with Google and opened Models and Service accounts. A new Console session
received a model reply. The Usage page showed the initiating principal, session
and token counts for the same request.

## Platform plan 69 slice 5 — local source checks

On 2026-11-15, [PR #259](https://github.com/OpenSDLC-Dev/managed-agent-console/pull/259)'s
candidate ran against the matching platform slice 5 working-tree snapshot based on `f28e2c9`.
All 21 model-free native tests passed. The new scenario checked the private cookie write,
persisted initiator after reload, unchanged pause state and the manual session's caller attribution.
The first run exposed an invalid service-account fixture name: deployment IDs contain an
underscore, which that API refuses. The fixture now uses lowercase letters, digits and hyphens.

The production build, typecheck, formatting, source lint, 210 mock browser tests and
2,114 unit tests passed. Coverage was 93.35% statements, 87.40% branches, 91.54% functions
and 94.65% lines. Three child-start probes exceeded their 5-second deadlines in the initial
parallel coverage run; an isolated run and the complete two-worker run passed unchanged.
Source lint excluded unrelated, untracked `.claude` artifacts already in the checkout.

Native startup stalled while WSL read the Windows checkout. The run used a Git archive of
the committed Console candidate, with the fixture correction, in an ext4 temporary directory.
Dependencies came from the frozen lockfile; the production build and canonical native commands
ran there. The platform verifier compared its candidate snapshot file-by-file with the working tree.
Runtime receipts confirmed cleanup of all owned processes, containers and volumes.

Chrome walked `native-deployment-initiator` and `native-deployment-initiator-form` in light and
dark themes. All four images were inspected; both themes' failure-artifact controls passed.
The authenticated reference's deployment form structure was inspected separately. Its Create
form has no initiator selector, so these shots verify the documented local extension, not a
pixel-identical reference screen or a published-image deployment.

Review at `dd8f9ea` confirmed the stale-refetch regression: the old GET overwrote
the saved cache value before the fix, and all five component contracts passed afterward.
The old native fixture failed its second standalone repetition at the unrelated account's login.
The corrected fixture passed both repetitions and all 21 native tests against platform `2f699e0`.
Chrome repeated the two surfaces in both themes; four tests and visual inspection passed.
All owned runtimes reported successful cleanup. The final Linux build and 2,125 unit tests passed,
with the same coverage totals above. The probe ratchet covered 314 tests across 12 seams.
Independent committed review found no remaining blocker, both PR review threads were resolved,
and the source candidate passed three-OS CI, Docker/Trivy and CodeQL.

## Platform plan 69 slice 4 — local source checks

On 2026-11-15, [PR #255](https://github.com/OpenSDLC-Dev/managed-agent-console/pull/255)'s
candidate used local platform slice 4 source based on `14985f8`.
The owned, model-free native fixture passed all 20 tests with real PostgreSQL and Chrome.
It confirmed limit persistence after reload, separate principal totals and retained credential IDs.
Existing SDK actor, revocation, cookie-boundary and failure-artifact checks also passed.
The runtime receipts confirmed removal of every owned process, container and volume.

Chrome walked five native surfaces in both themes: model limits, the limit form,
principal usage, principal requests and the owned-key list. All ten images were inspected.
The four affected mock surfaces were also re-shot in both themes.
Authenticated reference capture remained unavailable; these are local checks, not current reference fidelity or published-image acceptance.

The native run exposed two fixture errors that mock checks did not catch.
The provider profile is `anthropic-generic`; using the protocol name returned 400.
The added scenario exhausted the shared login window before the later SDK scenario.
It now starts a fresh window in the owned fixture database; the login-throttle assertions remain intact.

## Platform plan 69 slice 3 — prepublication checks

The 2026-11-08 local candidate used platform `158aa61e` and Console source based
on `e9a383a`. Independent verification repeated the browser-issued human and
service-account key checks, including pinned-SDK calls and cookie persistence readbacks.
Installed Chrome walked 27 native surfaces in each theme; reveals remained masked.
The runs preserved baseline resources and removed their recorded fixtures.

The independent no-cache local arm64 image build used pnpm 12.18.0.
Local test commands used pnpm 11.21.0. The Dockerfile enables Corepack without a pnpm pin;
the image build and local tests did not use the same package-manager version.

These are source-fixture results, not acceptance of a published Console image.
The [platform acceptance record](https://github.com/OpenSDLC-Dev/managed-agent-platform/blob/feat/plan-69-slice-3-owned-keys/docs/HISTORY.md#plan-69-slice-3-prepublication-client-checks)
holds mixed-receiver evidence and limits. Final source/image pairing and fresh
packaged Compose plus real-`ant` acceptance remain with that platform delivery.

## [Plan 10](./plan/10_model-gateway.md) — Model Gateway management (archived 2026-10-15)

PRs #215, #216, #218, #223, #224. Console screens for the platform's model gateway: providers
with their keys and upstream models, models and their routing, a first-run setup, each API key's
model access, Analytics → Usage, and the agent and Dream model select.

**Acceptance, against a real gateway (platform `2a528c6`, model-free):** a provider, a dummy key, an
upstream model and a model, made through the console's BFF, appeared on Models, in the agent
editor's model select, and as a grant on a console-minted key. Add provider listed all eight vendor
profiles the gateway publishes. With the key archived, the gateway refused to delete the model its
policy named (409), and the key's row removed the policy. Deleting in the gateway's order left no
rows. The run needed an isolated compose project with throwaway keys: the local stack's image
predated the gateway, and its `.env` lacked the `BRAIN_API_KEY` that the gateway service now
requires.

**What review found that CI did not:**

- None of the first-run setup's four writes is idempotent. Several review rounds found ways that a
  retry made a row twice: a reload re-offered the form, a lost answer or a lost lookup repeated the
  write, a retry looked up the form's edited values, and a lookup by name adopted an older provider.
  The rule that holds: a failed step is looked up, by what it sent, before it is tried again, and
  the provider lookup takes only a row that appeared after the write.
- Archiving a key leaves its gateway policy, and the policy blocks deleting any model it names. So
  an archived or expired key offers only to remove its policy: a grant on it serves no request.
- A number input hands the page `""` for text it cannot parse, and `""` read as "no limit". JSON
  writes Infinity as null, the same "no limit", and `Number` reads hex and rounds past 2^53. The
  gateway's number fields are now text inputs, and a value that would change on its way is not sent.
- A request priced per million tokens often costs under half a cent, which two decimals wrote as
  `0.00`, the same as free. Usage keeps two significant digits under a cent, on its axis too.
- A daily usage read may answer 50,000 rows, so every path that ran once per row or per group
  needed one pass or a cap: the grouping, the name lookups, the grouped table. `Map.groupBy`, the
  obvious one-pass tool, is newer than the browsers Next.js 16 supports (Chrome 111, Safari 16.4).
- A disabled Save gave no reason. It also blocked the empty-form refusal that the other agent
  fields rely on. Save now stays enabled and reports a missing model on the field.

Open: #219, #220, #221.

## [Plan 08](./plan/08_console-sso-rbac.md) — console SSO and role-aware UI (archived 2026-08-14)

Issue #56, PRs #92–#96, #100. Browser OIDC login, and the BFF forwarding the operator's own token in
place of the management key.

**Acceptance, against the bundled Casdoor:** the platform refused a `map-viewer`'s environment-create
in its own words, and a `map-admin` issued an environment key. The pair is the proof, not either
half — a viewer refused and an admin allowed on the same route is what shows the operator's token
travelled. Two defects it found, both invisible to CI: a completed sign-in landed on
`http://0.0.0.0:3300/agents`, the address the standalone server binds rather than the host the
browser used; and every query retried refusals, so a 403 was asked twice and the denial waited out a
backoff. The SSO login page and the account block cannot be walked while both automated tiers run in
password mode — compared by hand in Chrome, filed as #99.

## [Plan 07](./plan/07_console-issued-keys.md) — console-issued credentials (archived 2026-08-14)

Issue #56, PRs #86–#98. Environment-key and API-key issuance, on the two different console
namespaces the reference actually uses — `/api/oauth/…` and `/api/console/…` — each mirrored where it
was observed rather than unified into an invented one.

**Acceptance, against a real compose stack:** the real `ant beta:worker poll`, invoked exactly as the
console's setup guide prints it, authenticated on a console-issued key; the platform confirmed it
positively rather than by silence (`workers_polling: 1`, which only the authenticated poll path
produces), and revoking the key stopped the worker within one poll. Repeatable as
`test/e2e-live/keys.spec.ts`, spending no model tokens. Three things it found that green CI never
would: **the mock had invented the management-key prefix** (`sk-map-adm01-` against the platform's
`sk-map-api01-`) and it survived every tier because the mock and its assertions agreed with each
other; the same fixture answered `201` where the platform answers `200`; and the page put its primary
action under the table where every other list page puts it in the header. One trap for whoever
repeats the walkthrough: the browser extension's network panel labels the revoke **503** — it is not,
the response is 204 by three independent measurements. The artifact is in the observer.

## [Plan 06](./plan/06_google-sign-in.md) — Google sign-in (archived 2026-08-09)

Issues #69, #74; PRs #68–#80. A hostname with managed TLS, IAP in front of every request, and the
password out of the production pod — which ends up running no authentication code at all.

**Verified against the live deployment, not inferred from a green pipeline:** a Workspace account
reaches `/agents` with no password page; anonymous requests are refused by IAP; a Google account
_outside_ the Workspace is refused (confirmed by the maintainer); and a real session trace held open
for **252 seconds**, taking all sixteen 15-second `ping` frames as separate chunks and ending on
`session.deleted` — the proof that `timeoutSec: 3600` reached the load balancer the ingress
controller actually built. Four things it found by running: **IAP content-negotiates its refusal**
(JSON gets 401, a default `curl` gets a 302 to accounts.google.com — the plan had this backwards
until it was measured, so the smoke gate requires the `x-goog-iap-generated-response` header rather
than a bare 401); binding the container to `127.0.0.1` would have broken the deployment rather than
hardened it, quietly, because container-native load balancing delivers to the Pod IP;
`kubectl apply` cannot remove an env var a `rollout undo` re-added, so the removal is stated with
`kubectl set env`; and an unbounded revision history means no credential can ever be retired, since
old ReplicaSets keep their whole pod template — `revisionHistoryLimit: 3` is a security boundary here,
not housekeeping.

## [Plan 05](./plan/05_release-management.md) — release management (archived 2026-08-08)

PRs #42–#54, release PR #46. Versions, tags, hand-written release notes, and a multi-arch image at
`ghcr.io/opensdlc-dev/managed-agent-console`.

**Proven by cutting 0.2.0 through the finished machinery** rather than by describing it. Four things
it found: the first release PR would have failed CI forever, because release-please writes its
manifest compactly and `format:check` runs over a file no human edits; the GHCR package is **private
on first publish** even for a public repository, so the README's `docker run` fails for outside
readers until it is flipped by hand; the release-notes rewrite sat behind the image build, so a
failed build would have left a published release wearing a placeholder body; and `release:prepare`
bumped README's image pins but not its status line.

## [Plan 04](./plan/04_verification-hardening.md) — verification hardening (archived 2026-08-07)

Issue #31, PRs #32–#38. Zod schemas as the transcription of record, contract-violation probes with a
`pnpm probes:check` ratchet, semantic `data-*` attributes in e2e, and an enumerated fidelity
manifest.

The one-shot audit against Anthropic's TypeScript SDK found **zero transcription bugs** and 22 benign
divergences ([docs/wire-divergences.md](./wire-divergences.md)); the probes found and fixed a real
page-killing unguarded `usage` read on two surfaces. Two findings about the work itself: the first
fidelity run passed 46/46 while shooting six lists of **skeleton bars**, because `DataTable` carried
no `aria-busy` marker; and slice 3's first implementation broke its own convention.

## [Plan 03](./plan/03_ux-parity.md) — UX parity from already-served data (archived 2026-08-04)

Issue #24, PRs #25–#29. Trace readability (offsets, span durations, idle bands, honest JSON
fallback), the wire filters that had been served since v1 and never rendered, the Transcript | Debug
split, and the agent-editor reshape.

## [Plan 02](./plan/02_quality-guardrails.md) — quality guardrails (archived 2026-08-02)

Issue #11, PRs #12, #20. `.gitattributes`, a 3-OS matrix behind a stable `ci-ok` join check,
SHA-pinned actions, Dependabot, CodeQL, a trivy gate, and coverage ≥90% enforced in config.

The trivy gate caught 6 real fixable CVEs on its first run and the axe smoke caught 5 unlabeled
controls; the suite went 20 → 415 tests against an honest 10.3% baseline. Codex's first review landed
on the archival PR itself, caught a real defect, and blocked the merge until it was resolved.

## [Plan 01](./plan/01_v1-console.md) — v1 console (archived 2026-08-02)

PRs #1–#9. The whole operator console in five slices: shell and BFF, read-only pages, the live SSE
trace with HITL approval, the write paths, then polish.

Live acceptance ran 2026-08-02 against a real compose stack (MiniMax-M3 endpoint) and passed the full
UI-driven loop — `always_ask` bash agent, file upload and mount, vault and sealed credential, live
trace, deny-then-approve round trip to completion.
