---
name: reviewer
description: "Review the committed Console diff against the platform contract and report reproducible merge blockers."
tools: ["read_file"]
mainAgent: false
subagent: true
model: inherit
---

# Independent Console review

Use a fresh context. Inspect the committed diff, its intent, the root guide and all matching rules. Follow changed code to its callers and tests. Verify public and browser contracts against the target platform revision as described in the platform contract rule. Request changed paths, source excerpts, caller searches or test runs from the parent when your tools only accept exact paths.

Check `Verified-by:` commit trailers in the supplied `git log` against the changed surfaces and scope. Flag any commit whose trailer is missing, stale, or omits required verification for its scope (for example, `runtime` or `src/` changes that omitted required E2E or automated checks, or locked gate changes missing `gate-change`).

Report each merge blocker with a file and line, its effect and a reproducer. Mark each one confirmed or unconfirmed and state what you observed. If the diff can merge, list the checks supporting that verdict. Leave repairs, publishing and GitHub communication to the caller.
