import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  computeTreeFingerprint,
  loadEffectiveChecks,
  verifyStatus,
} from "./verify-check.mjs";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const emptyHooks = mkdtempSync(join(tmpdir(), "Console verify empty hooks "));
after(() => rmSync(emptyHooks, { recursive: true, force: true }));

const HOSTS = ["claude", "codex", "antigravity"];
const VERIFY_SCRIPT = "scripts/verify-check.mjs";
const PRE_TOOL_HOOK = ".harness/hooks/pre-tool-gate.mjs";
const STOP_HOOK = ".harness/hooks/stop-gate.mjs";

function runCmd(cwd, program, args, options = {}) {
  const env = { ...process.env, ...options.env };
  for (const key of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_COMMON_DIR",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_PREFIX",
  ]) {
    delete env[key];
  }
  const entry = Number(env.GIT_CONFIG_COUNT ?? 0);
  env.GIT_CONFIG_COUNT = String(entry + 1);
  env["GIT_CONFIG_KEY_" + entry] = "core.hooksPath";
  env["GIT_CONFIG_VALUE_" + entry] = emptyHooks;
  const cmdArgs =
    program === "git" ? ["-c", "core.hooksPath=" + emptyHooks, ...args] : args;
  const result = spawnSync(program, cmdArgs, {
    cwd,
    ...options,
    env,
    encoding: "utf8",
  });
  assert.ifError(result.error);
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    text: (result.stdout ?? "") + (result.stderr ?? ""),
  };
}

function pass(result) {
  assert.equal(result.status, 0, result.text);
  return result;
}

function fail(result, pattern) {
  assert.notEqual(result.status, 0, result.text);
  if (pattern) assert.match(result.text, pattern);
  return result;
}

function setFile(cwd, relPath, content) {
  const full = join(cwd, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function readText(cwd, relPath) {
  return readFileSync(join(cwd, relPath), "utf8");
}

function gitCommit(cwd, message = "initial") {
  pass(
    runCmd(cwd, "git", [
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "commit.gpgSign=false",
      "commit",
      "-qm",
      message,
    ]),
  );
}

function createFixtureRepo(t, { includeBaselineChecks = true } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), "Console verify fixture "));
  t.after(() =>
    rmSync(tmp, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 100,
    }),
  );
  const cwd = join(tmp, "repo");
  mkdirSync(cwd);
  pass(runCmd(cwd, "git", ["init", "-q", "-b", "main"]));
  cpSync(join(repoRoot, ".gitattributes"), join(cwd, ".gitattributes"));
  setFile(cwd, ".gitignore", "/.verify/\n");
  setFile(cwd, "README.md", "# Fixture Repo\n");
  setFile(cwd, "src/index.ts", "export const ok = true;\n");
  cpSync(join(repoRoot, VERIFY_SCRIPT), join(cwd, VERIFY_SCRIPT));
  cpSync(join(repoRoot, PRE_TOOL_HOOK), join(cwd, PRE_TOOL_HOOK));
  cpSync(join(repoRoot, STOP_HOOK), join(cwd, STOP_HOOK));
  cpSync(
    join(repoRoot, ".harness/verify/gate.json"),
    join(cwd, ".harness/verify/gate.json"),
  );
  if (includeBaselineChecks) {
    cpSync(
      join(repoRoot, ".harness/verify/checks.json"),
      join(cwd, ".harness/verify/checks.json"),
    );
  }
  pass(runCmd(cwd, "git", ["add", "."]));
  gitCommit(cwd, "chore: baseline");
  return { tmp, cwd };
}

function runVerify(cwd, ...args) {
  return runCmd(cwd, process.execPath, [join(cwd, VERIFY_SCRIPT), ...args]);
}

function runHook(cwd, hookRel, host, payload) {
  return runCmd(cwd, process.execPath, [join(cwd, hookRel), host], {
    input: JSON.stringify(payload),
  });
}

function writeValidEvidence(
  cwd,
  {
    fp12,
    verdict = "PASS",
    change = "Update fixture module",
    scope = "runtime",
    tests = "pnpm test (10 passed, 0 failed, 0 skipped)",
    triggered = ["- secrets-and-proof: pass — scanned diff and proof dir"],
    e2e = `Ran Playwright E2E against Mock Edge at http://127.0.0.1:3100; proof in .verify/proof/${fp12}/e2e.log`,
    notChecked = "Live platform deployment (opt-in only)",
    verifiedBy = `lint, typecheck, unit, e2e (fp:${fp12})`,
    proofFile = "e2e.log",
    proofContent = "playwright: 2 passed, 0 failed\n",
  },
) {
  if (proofFile && proofContent !== null) {
    setFile(cwd, `.verify/proof/${fp12}/${proofFile}`, proofContent);
  }
  const lines = [
    `TREE-FINGERPRINT: ${fp12}`,
    `VERDICT: ${verdict}`,
    `CHANGE: ${change}`,
    `SCOPE: ${scope}`,
    `TESTS: ${tests}`,
    "TRIGGERED:",
    ...triggered,
    `E2E: ${e2e}`,
    `NOT CHECKED: ${notChecked}`,
    `VERIFIED-BY: ${verifiedBy}`,
    "",
  ];
  setFile(cwd, ".verify/evidence.md", lines.join("\n"));
}

test("computeTreeFingerprint invariants across git add, rm vs git rm, git commit, .verify writes, and edits", (t) => {
  const { cwd } = createFixtureRepo(t);
  const fp0 = computeTreeFingerprint(cwd);
  assert.match(fp0, /^[0-9a-f]{12}$/);

  // Writes inside .verify/ must not change fp12.
  setFile(cwd, ".verify/evidence.md", "draft\n");
  setFile(cwd, `.verify/proof/${fp0}/log.txt`, "proof\n");
  assert.equal(computeTreeFingerprint(cwd), fp0);

  // Adding a new untracked file changes fp12, and git add keeps fp12 identical.
  setFile(cwd, "notes.txt", "hello\n");
  const fpAdded = computeTreeFingerprint(cwd);
  assert.notEqual(fpAdded, fp0);
  pass(runCmd(cwd, "git", ["add", "notes.txt"]));
  assert.equal(computeTreeFingerprint(cwd), fpAdded);

  // Committing keeps fp12 identical.
  gitCommit(cwd, "docs: add notes");
  assert.equal(computeTreeFingerprint(cwd), fpAdded);

  // 1-byte edit changes fp12.
  setFile(cwd, "notes.txt", "hellO\n");
  const fpEdited = computeTreeFingerprint(cwd);
  assert.notEqual(fpEdited, fpAdded);
  setFile(cwd, "notes.txt", "hello\n");
  assert.equal(computeTreeFingerprint(cwd), fpAdded);

  // Unstaged rm vs staged git rm yield the exact same fp12 (matching fp0).
  unlinkSync(join(cwd, "notes.txt"));
  const fpUnstagedRm = computeTreeFingerprint(cwd);
  assert.equal(fpUnstagedRm, fp0);
  pass(runCmd(cwd, "git", ["rm", "-q", "notes.txt"]));
  assert.equal(computeTreeFingerprint(cwd), fpUnstagedRm);
  gitCommit(cwd, "docs: remove notes");
  assert.equal(computeTreeFingerprint(cwd), fp0);

  // Symlink target change alters fp12 (POSIX).
  if (process.platform !== "win32") {
    symlinkSync("README.md", join(cwd, "doc-link"));
    const fpLink1 = computeTreeFingerprint(cwd);
    assert.notEqual(fpLink1, fp0);
    unlinkSync(join(cwd, "doc-link"));
    symlinkSync("src/index.ts", join(cwd, "doc-link"));
    const fpLink2 = computeTreeFingerprint(cwd);
    assert.notEqual(fpLink2, fpLink1);
  }
});

test("triggers classifies scope, matches nested & route-group globs, and locks gate files", (t) => {
  const { cwd } = createFixtureRepo(t);
  pass(runCmd(cwd, "git", ["checkout", "-qb", "feature/ui"]));

  // Non-runtime doc edit.
  setFile(cwd, "docs/guide.md", "# Guide\n");
  let out = pass(runVerify(cwd, "triggers")).stdout;
  assert.match(out, /^SCOPE: non-runtime$/m);
  assert.match(out, /- secrets-and-proof:/);
  assert.doesNotMatch(out, /- ui-fidelity:/);

  // Runtime edit in Next.js route group triggers workspace-isolation, probe-ratchet, ui-fidelity, secrets-and-proof.
  setFile(
    cwd,
    "src/app/(console)/workspaces/[workspace]/page.tsx",
    "export default function Page() { return null; }\n",
  );
  out = pass(runVerify(cwd, "triggers")).stdout;
  assert.match(out, /^SCOPE: runtime$/m);
  for (const id of [
    "probe-ratchet",
    "ui-fidelity",
    "workspace-isolation",
    "secrets-and-proof",
  ]) {
    assert.match(out, new RegExp(`- ${id}:`), `expected ${id} triggered`);
  }

  // Editing a locked gate file fails without --allow-gate-change, passes with it.
  setFile(cwd, ".harness/verify/gate.json", '{\n  "mode": "observe"\n}\n');
  fail(
    runVerify(cwd, "triggers"),
    /FAIL locked gate file changed: \.harness\/verify\/gate\.json/,
  );
  const allowed = pass(
    runVerify(cwd, "triggers", "--allow-gate-change"),
  ).stdout;
  assert.match(allowed, /LOCKED-GATE-FILES: \.harness\/verify\/gate\.json/);
  assert.match(allowed, /- harness-integrity:/);
});

test("baseline checks cannot be weakened on a branch and bootstrap uses working-tree checks", (t) => {
  // Bootstrap repo without checks.json in base commit.
  const { cwd: bootCwd } = createFixtureRepo(t, {
    includeBaselineChecks: false,
  });
  pass(runCmd(bootCwd, "git", ["checkout", "-qb", "bootstrap"]));
  cpSync(
    join(repoRoot, ".harness/verify/checks.json"),
    join(bootCwd, ".harness/verify/checks.json"),
  );
  const bootOut = pass(
    runVerify(bootCwd, "triggers", "--allow-gate-change"),
  ).stdout;
  assert.match(bootOut, /- harness-integrity:/);
  assert.match(bootOut, /- secrets-and-proof:/);

  // Normal repo: modifying working-tree checks.json cannot weaken or drop baseline checks without --allow-gate-change.
  const { cwd } = createFixtureRepo(t);
  pass(runCmd(cwd, "git", ["checkout", "-qb", "branch-check"]));
  setFile(cwd, "src/lib/platform/client.ts", "export const x = 1;\n");
  setFile(
    cwd,
    ".harness/verify/checks.json",
    JSON.stringify(
      {
        checks: [
          {
            id: "platform-boundary",
            when: ["never-matches/**"],
            check: "weakened",
            why: "weakened",
          },
          {
            id: "extra-branch-check",
            when: ["src/lib/platform/**"],
            check: "extra check",
            why: "extra why",
          },
        ],
      },
      null,
      2,
    ) + "\n",
  );
  const effectiveNormal = loadEffectiveChecks(cwd, "main", false);
  const pbNormal = effectiveNormal.find((c) => c.id === "platform-boundary");
  assert.ok(pbNormal.when.includes("src/lib/platform/**"));
  assert.ok(effectiveNormal.some((c) => c.id === "secrets-and-proof"));
  assert.ok(effectiveNormal.some((c) => c.id === "extra-branch-check"));

  const effectiveAllowed = loadEffectiveChecks(cwd, "main", true);
  const pbAllowed = effectiveAllowed.find((c) => c.id === "platform-boundary");
  assert.deepEqual(pbAllowed.when, ["never-matches/**"]);
});

test("stamp validates evidence, proof hashes, skipped tests, secrets, gate-change token, and survives commit", (t) => {
  const { cwd } = createFixtureRepo(t);
  pass(runCmd(cwd, "git", ["checkout", "-qb", "feat/runtime-change"]));
  setFile(
    cwd,
    "src/app/api/health/route.ts",
    "export function GET() { return new Response('ok'); }\n",
  );
  const fp12 = computeTreeFingerprint(cwd);

  // Rejects non-runtime claim on runtime diff.
  writeValidEvidence(cwd, {
    fp12,
    scope: "non-runtime",
    triggered: [
      "- platform-boundary: pass — verified cookie/CSRF boundary",
      "- ui-fidelity: pass — API route only, no UI surface change",
      "- secrets-and-proof: pass — 0 secrets",
    ],
    e2e: `non-runtime check saved in .verify/proof/${fp12}/e2e.log`,
  });
  fail(runVerify(cwd, "stamp"), /SCOPE claims `non-runtime`/);

  // Rejects skipped tests.
  writeValidEvidence(cwd, {
    fp12,
    tests: "pnpm test (9 passed, 0 failed, 1 skipped)",
    triggered: [
      "- platform-boundary: pass — verified cookie/CSRF boundary",
      "- ui-fidelity: pass — API route only",
      "- secrets-and-proof: pass — 0 secrets",
    ],
  });
  fail(runVerify(cwd, "stamp"), /non-zero skipped/);

  // Rejects missing triggered check.
  writeValidEvidence(cwd, {
    fp12,
    triggered: ["- secrets-and-proof: pass — 0 secrets"],
  });
  fail(runVerify(cwd, "stamp"), /platform-boundary/);

  // Rejects VERDICT: FAIL.
  writeValidEvidence(cwd, {
    fp12,
    verdict: "FAIL",
    triggered: [
      "- platform-boundary: pass — ok",
      "- ui-fidelity: pass — ok",
      "- secrets-and-proof: pass — ok",
    ],
  });
  fail(runVerify(cwd, "stamp"), /VERDICT is FAIL/);

  // Rejects VERDICT: BLOCKED without NEEDS-HUMAN.md, accepts once NEEDS-HUMAN.md is non-empty.
  writeValidEvidence(cwd, {
    fp12,
    verdict: "BLOCKED",
    verifiedBy: `blocked (fp:${fp12})`,
  });
  fail(runVerify(cwd, "stamp"), /NEEDS-HUMAN\.md/);
  setFile(cwd, ".verify/NEEDS-HUMAN.md", "Blocked on external credentials.\n");
  pass(runVerify(cwd, "stamp"));
  assert.equal(verifyStatus(cwd).verdict, "BLOCKED");
  rmSync(join(cwd, ".verify/NEEDS-HUMAN.md"));

  // Rejects secrets in proof dir or diff (constructed dynamically so test file itself has no literal secret).
  const fakeAnthropicKey = "sk-ant-" + "api03_fixture1234567890";
  writeValidEvidence(cwd, {
    fp12,
    triggered: [
      "- platform-boundary: pass — verified",
      "- ui-fidelity: pass — verified",
      "- secrets-and-proof: pass — verified",
    ],
    proofContent: `leaked=${fakeAnthropicKey}\n`,
  });
  fail(runVerify(cwd, "stamp"), /Secret scan failed.*Anthropic API key/);

  // Valid runtime PASS stamps cleanly and remains OK after git add + git commit!
  writeValidEvidence(cwd, {
    fp12,
    triggered: [
      "- platform-boundary: pass — verified cookie/CSRF boundary in mock edge",
      "- ui-fidelity: pass — route handler only, existing fidelity green",
      "- secrets-and-proof: pass — scanned diff and proof dir, 0 secrets",
    ],
    proofContent: "playwright: 4 passed, 0 failed, 0 skipped\n",
  });
  pass(runVerify(cwd, "stamp"));
  pass(runVerify(cwd, "status"));
  const beforeCommit = verifyStatus(cwd);
  assert.equal(beforeCommit.ok, true);
  assert.equal(beforeCommit.fp12, fp12);

  pass(runCmd(cwd, "git", ["add", "."]));
  gitCommit(
    cwd,
    `feat: health route\n\nVerified-by: ${beforeCommit.verifiedBy}`,
  );
  pass(runVerify(cwd, "status"));
  assert.equal(verifyStatus(cwd).fp12, fp12);

  // Tampering with proof file or stamp invalidates verifyStatus.
  setFile(cwd, `.verify/proof/${fp12}/e2e.log`, "tampered\n");
  const afterProofTamper = verifyStatus(cwd);
  assert.equal(afterProofTamper.ok, false);
  assert.match(afterProofTamper.reasons.join(" "), /modified after stamp/);
  fail(runVerify(cwd, "status"), /modified after stamp/);

  // Locked gate change requires gate-change token in VERIFIED-BY.
  setFile(cwd, ".harness/verify/gate.json", '{\n  "mode": "enforce"\n}\n ');
  const fpGate = computeTreeFingerprint(cwd);
  writeValidEvidence(cwd, {
    fp12: fpGate,
    triggered: [
      "- platform-boundary: pass — ok",
      "- ui-fidelity: pass — ok",
      "- harness-integrity: pass — ok",
      "- secrets-and-proof: pass — ok",
    ],
    verifiedBy: `lint, unit, e2e (fp:${fpGate})`,
  });
  fail(runVerify(cwd, "stamp", "--allow-gate-change"), /gate-change/);
  writeValidEvidence(cwd, {
    fp12: fpGate,
    triggered: [
      "- platform-boundary: pass — ok",
      "- ui-fidelity: pass — ok",
      "- harness-integrity: pass — ok",
      "- secrets-and-proof: pass — ok",
    ],
    verifiedBy: `lint, unit, e2e, gate-change (fp:${fpGate})`,
  });
  pass(runVerify(cwd, "stamp", "--allow-gate-change"));
  assert.equal(verifyStatus(cwd).gateChange, true);
});

test("stamp supports non-runtime scope cleanly", (t) => {
  const { cwd } = createFixtureRepo(t);
  pass(runCmd(cwd, "git", ["checkout", "-qb", "docs/readme"]));
  setFile(cwd, "README.md", "# Updated Fixture Repo\n");
  const fp12 = computeTreeFingerprint(cwd);

  writeValidEvidence(cwd, {
    fp12,
    scope: "non-runtime",
    triggered: ["- secrets-and-proof: pass — verified 0 secrets"],
    e2e: `non-runtime doc update; proof in .verify/proof/${fp12}/check.txt`,
    proofFile: "check.txt",
    proofContent: "docs check ok\n",
  });
  pass(runVerify(cwd, "stamp"));
  const status = verifyStatus(cwd);
  assert.equal(status.ok, true);
  assert.equal(status.scope, "non-runtime");
});

function makeToolPayload(
  host,
  { toolName, command, filePath, cwd, sid = "sess-1" },
) {
  if (host === "antigravity") {
    const args = {};
    if (command !== undefined) args.CommandLine = command;
    if (filePath !== undefined) args.Path = filePath;
    return {
      conversationId: sid,
      cwd,
      toolCall: { name: toolName, args },
    };
  }
  const tool_input = {};
  if (command !== undefined) tool_input.command = command;
  if (filePath !== undefined) tool_input.file_path = filePath;
  return {
    session_id: sid,
    cwd,
    hook_event_name: "PreToolUse",
    tool_name: toolName,
    tool_input,
  };
}

function assertPreToolAllow(host, result) {
  assert.equal(result.status, 0, result.text);
  if (host === "antigravity") {
    assert.deepEqual(JSON.parse(result.stdout), { decision: "allow" });
  } else {
    assert.equal(result.stdout.trim(), "");
  }
}

function assertPreToolDeny(host, result, pattern) {
  assert.equal(result.status, 0, result.text);
  const parsed = JSON.parse(result.stdout);
  if (host === "antigravity") {
    assert.equal(parsed.decision, "deny");
    assert.match(parsed.reason, pattern);
  } else {
    assert.equal(parsed.hookSpecificOutput.hookEventName, "PreToolUse");
    assert.equal(parsed.hookSpecificOutput.permissionDecision, "deny");
    assert.match(parsed.hookSpecificOutput.permissionDecisionReason, pattern);
  }
}

test("pre-tool-gate enforces stamp protection and git commit rules across all 3 hosts", (t) => {
  const { cwd } = createFixtureRepo(t);
  pass(runCmd(cwd, "git", ["checkout", "-qb", "feat/gate-test"]));
  setFile(cwd, "README.md", "# Changed\n");
  const fp12 = computeTreeFingerprint(cwd);

  for (const host of HOSTS) {
    const shellTool = host === "antigravity" ? "run_command" : "Bash";
    const writeTool = host === "antigravity" ? "write_file" : "Write";

    // Direct stamp file write is ALWAYS denied.
    assertPreToolDeny(
      host,
      runHook(
        cwd,
        PRE_TOOL_HOOK,
        host,
        makeToolPayload(host, {
          toolName: writeTool,
          filePath: ".verify/.verify-stamp.json",
          cwd,
        }),
      ),
      /\.verify-stamp\.json/,
    );

    // Shell write to stamp is ALWAYS denied, while read-only cat is allowed.
    assertPreToolDeny(
      host,
      runHook(
        cwd,
        PRE_TOOL_HOOK,
        host,
        makeToolPayload(host, {
          toolName: shellTool,
          command: "echo '{}' > .verify/.verify-stamp.json",
          cwd,
        }),
      ),
      /\.verify-stamp\.json/,
    );
    assertPreToolAllow(
      host,
      runHook(
        cwd,
        PRE_TOOL_HOOK,
        host,
        makeToolPayload(host, {
          toolName: shellTool,
          command: "cat .verify/.verify-stamp.json",
          cwd,
        }),
      ),
    );

    // Non-commit commands mentioning git commit or commit-tree are allowed.
    assertPreToolAllow(
      host,
      runHook(
        cwd,
        PRE_TOOL_HOOK,
        host,
        makeToolPayload(host, {
          toolName: shellTool,
          command:
            'echo "git commit -m nope" && git commit-tree HEAD^{tree} -m ok',
          cwd,
        }),
      ),
    );

    // Unverified git commit is hard-denied (even on repeated retries).
    for (let attempt = 0; attempt < 2; attempt++) {
      assertPreToolDeny(
        host,
        runHook(
          cwd,
          PRE_TOOL_HOOK,
          host,
          makeToolPayload(host, {
            toolName: shellTool,
            command: 'git add -A && git commit -m "docs: unverified"',
            cwd,
          }),
        ),
        /not PASS/,
      );
    }
  }

  // Codex apply_patch and Claude MultiEdit targeting stamp are also hard-denied.
  assertPreToolDeny(
    "codex",
    runHook(cwd, PRE_TOOL_HOOK, "codex", {
      session_id: "sess-patch",
      cwd,
      hook_event_name: "PreToolUse",
      tool_name: "apply_patch",
      tool_input: {
        patch:
          "*** Begin Patch\n*** Update File: .verify/.verify-stamp.json\n*** End Patch",
      },
    }),
    /\.verify-stamp\.json/,
  );
  assertPreToolDeny(
    "claude",
    runHook(cwd, PRE_TOOL_HOOK, "claude", {
      session_id: "sess-multi",
      cwd,
      hook_event_name: "PreToolUse",
      tool_name: "MultiEdit",
      tool_input: {
        edits: [{ file_path: ".verify/.verify-stamp.json" }],
      },
    }),
    /\.verify-stamp\.json/,
  );
  assertPreToolDeny(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: `sh -c 'git commit -m "docs: wrapped unverified"'`,
        cwd,
      }),
    ),
    /not PASS/,
  );

  // Mint valid PASS stamp.
  writeValidEvidence(cwd, {
    fp12,
    scope: "non-runtime",
    triggered: ["- secrets-and-proof: pass — ok"],
    e2e: `non-runtime doc update; proof in .verify/proof/${fp12}/out.txt`,
    proofFile: "out.txt",
    proofContent: "ok\n",
  });
  pass(runVerify(cwd, "stamp"));
  const { verifiedBy } = verifyStatus(cwd);
  setFile(
    cwd,
    "commit-msg.txt",
    `docs: from file\n\nVerified-by: ${verifiedBy}\n`,
  );
  // Re-stamp because commit-msg.txt changed tree fp12.
  const fp2 = computeTreeFingerprint(cwd);
  writeValidEvidence(cwd, {
    fp12: fp2,
    scope: "non-runtime",
    triggered: ["- secrets-and-proof: pass — ok"],
    e2e: `non-runtime doc update; proof in .verify/proof/${fp2}/out.txt`,
    proofFile: "out.txt",
    proofContent: "ok\n",
  });
  pass(runVerify(cwd, "stamp"));
  const status2 = verifyStatus(cwd);
  setFile(
    cwd,
    ".verify/msg.txt",
    `docs: from file\n\nVerified-by: ${status2.verifiedBy}\n`,
  );

  for (const host of HOSTS) {
    const shellTool = host === "antigravity" ? "run_command" : "Bash";

    // --no-verify and -n (including -anm) are denied even with valid PASS stamp.
    for (const badCmd of [
      `git commit --no-verify -m "docs: ok" -m "Verified-by: ${status2.verifiedBy}"`,
      `git commit -n -m "docs: ok" -m "Verified-by: ${status2.verifiedBy}"`,
      `git commit -anm "docs: ok\n\nVerified-by: ${status2.verifiedBy}"`,
    ]) {
      assertPreToolDeny(
        host,
        runHook(
          cwd,
          PRE_TOOL_HOOK,
          host,
          makeToolPayload(host, { toolName: shellTool, command: badCmd, cwd }),
        ),
        /--no-verify/,
      );
    }

    // Missing Verified-by trailer is denied.
    assertPreToolDeny(
      host,
      runHook(
        cwd,
        PRE_TOOL_HOOK,
        host,
        makeToolPayload(host, {
          toolName: shellTool,
          command: 'git commit -m "docs: missing trailer"',
          cwd,
        }),
      ),
      /Verified-by:/,
    );

    // Valid commit forms are allowed.
    for (const goodCmd of [
      `git commit -m "docs: ok" -m "Verified-by: ${status2.verifiedBy}"`,
      `git -C . commit -m "$(cat <<'EOF'\ndocs: heredoc\n\nVerified-by: ${status2.verifiedBy}\nEOF\n)"`,
      `git commit -F - <<'EOF'\ndocs: stdin heredoc\n\nVerified-by: ${status2.verifiedBy}\nEOF`,
      `git add -A && git commit -F .verify/msg.txt`,
    ]) {
      assertPreToolAllow(
        host,
        runHook(
          cwd,
          PRE_TOOL_HOOK,
          host,
          makeToolPayload(host, { toolName: shellTool, command: goodCmd, cwd }),
        ),
      );
    }
  }

  // Observe mode allows git commit without trailer but logs; direct stamp write STILL denied!
  setFile(cwd, ".harness/verify/gate.json", '{\n  "mode": "observe"\n}\n');
  assertPreToolAllow(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: 'git commit -m "docs: observe mode"',
        cwd,
      }),
    ),
  );
  assert.match(readText(cwd, ".verify/gate.log"), /observe pre-tool-gate/);

  // Even in mode=off, direct write to .verify/.verify-stamp.json is hard-denied!
  setFile(cwd, ".harness/verify/gate.json", '{\n  "mode": "off"\n}\n');
  assertPreToolDeny(
    "antigravity",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "antigravity",
      makeToolPayload("antigravity", {
        toolName: "edit_file",
        filePath: ".verify/.verify-stamp.json",
        cwd,
      }),
    ),
    /\.verify-stamp\.json/,
  );
  assertPreToolAllow(
    "antigravity",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "antigravity",
      makeToolPayload("antigravity", {
        toolName: "run_command",
        command: 'git commit -m "docs: off mode"',
        cwd,
      }),
    ),
  );
});

function assertStopAllow(host, result) {
  assert.equal(result.status, 0, result.text);
  if (host === "antigravity") {
    assert.deepEqual(JSON.parse(result.stdout), { decision: "stop" });
  } else {
    assert.equal(result.stdout.trim(), "");
  }
}

function assertStopBlock(host, result, pattern) {
  assert.equal(result.status, 0, result.text);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.decision, host === "antigravity" ? "continue" : "block");
  assert.match(parsed.reason, pattern);
}

test("stop-gate handles clean baseline, subagents, terminationReason, PASS/BLOCKED, and 3-round escalation across all 3 hosts", (t) => {
  const { cwd } = createFixtureRepo(t);
  const cleanFp = computeTreeFingerprint(cwd);

  // Clean repo with no session file allows stop.
  for (const host of HOSTS) {
    const payload =
      host === "antigravity"
        ? {
            conversationId: `clean-${host}`,
            cwd,
            terminationReason: "NO_TOOL_CALL",
          }
        : { session_id: `clean-${host}`, cwd };
    assertStopAllow(host, runHook(cwd, STOP_HOOK, host, payload));
  }

  // Dirty worktree, but session baselineFp12 matches liveFp12 -> allows stop.
  setFile(cwd, "README.md", "# Dirty before session\n");
  const dirtyFp = computeTreeFingerprint(cwd);
  assert.notEqual(dirtyFp, cleanFp);
  setFile(
    cwd,
    ".verify/sessions/unchanged-sess.json",
    JSON.stringify({
      sessionId: "unchanged-sess",
      baselineFp12: dirtyFp,
      stopAttempts: 0,
    }),
  );
  assertStopAllow(
    "claude",
    runHook(cwd, STOP_HOOK, "claude", { session_id: "unchanged-sess", cwd }),
  );

  // Subagent bypass and Antigravity non-NO_TOOL_CALL bypass.
  assertStopAllow(
    "claude",
    runHook(cwd, STOP_HOOK, "claude", {
      session_id: "sub-1",
      agent_type: "reviewer",
      cwd,
    }),
  );
  assertStopAllow(
    "antigravity",
    runHook(cwd, STOP_HOOK, "antigravity", {
      conversationId: "cancel-1",
      terminationReason: "USER_CANCEL",
      cwd,
    }),
  );

  // 3-round escalation across all 3 hosts when dirty & unverified.
  for (const host of HOSTS) {
    const sid = `escalate-${host}`;
    const payload =
      host === "antigravity"
        ? { conversationId: sid, cwd, terminationReason: "NO_TOOL_CALL" }
        : { session_id: sid, cwd };

    assertStopBlock(
      host,
      runHook(cwd, STOP_HOOK, host, payload),
      /attempt 1\/3/,
    );
    assertStopBlock(
      host,
      runHook(cwd, STOP_HOOK, host, payload),
      /attempt 2\/3/,
    );
    assertStopBlock(
      host,
      runHook(cwd, STOP_HOOK, host, payload),
      /attempt 3\/3/,
    );

    // 4th stop escalates to NEEDS-HUMAN.md, resets stopAttempts to 0, and allows stop!
    assertStopAllow(host, runHook(cwd, STOP_HOOK, host, payload));
    const sessionState = JSON.parse(
      readText(cwd, `.verify/sessions/${sid}.json`),
    );
    assert.equal(sessionState.stopAttempts, 0);
    const needsHuman = readText(cwd, ".verify/NEEDS-HUMAN.md");
    assert.match(needsHuman, new RegExp(`Session: ${sid}`));
    assert.match(needsHuman, new RegExp(`Tree fingerprint: ${dirtyFp}`));
  }

  // Once stamped PASS, stop-gate allows stop and resets stopAttempts.
  const passSid = "pass-reset";
  setFile(
    cwd,
    ".verify/sessions/pass-reset.json",
    JSON.stringify({
      sessionId: passSid,
      baselineFp12: cleanFp,
      stopAttempts: 2,
    }),
  );
  writeValidEvidence(cwd, {
    fp12: dirtyFp,
    scope: "non-runtime",
    triggered: ["- secrets-and-proof: pass — ok"],
    e2e: `non-runtime doc update; proof in .verify/proof/${dirtyFp}/out.txt`,
    proofFile: "out.txt",
    proofContent: "ok\n",
  });
  pass(runVerify(cwd, "stamp"));
  assertStopAllow(
    "codex",
    runHook(cwd, STOP_HOOK, "codex", { session_id: passSid, cwd }),
  );
  assert.equal(
    JSON.parse(readText(cwd, ".verify/sessions/pass-reset.json")).stopAttempts,
    0,
  );

  // VERDICT: BLOCKED with non-empty NEEDS-HUMAN.md also allows stop.
  setFile(cwd, "README.md", "# Blocked change\n");
  const blockedFp = computeTreeFingerprint(cwd);
  setFile(cwd, ".verify/NEEDS-HUMAN.md", "Need credentials from operator.\n");
  writeValidEvidence(cwd, {
    fp12: blockedFp,
    verdict: "BLOCKED",
    scope: "non-runtime",
    verifiedBy: `blocked (fp:${blockedFp})`,
    proofFile: null,
    proofContent: null,
  });
  pass(runVerify(cwd, "stamp"));
  assertStopAllow(
    "antigravity",
    runHook(cwd, STOP_HOOK, "antigravity", {
      conversationId: "blocked-sess",
      cwd,
      terminationReason: "NO_TOOL_CALL",
    }),
  );

  // Observe and off modes allow stop even when unverified.
  setFile(cwd, "README.md", "# Unverified again\n");
  setFile(cwd, ".harness/verify/gate.json", '{\n  "mode": "observe"\n}\n');
  assertStopAllow(
    "claude",
    runHook(cwd, STOP_HOOK, "claude", { session_id: "obs-1", cwd }),
  );
  assert.match(readText(cwd, ".verify/gate.log"), /observe stop-gate obs-1/);

  setFile(cwd, ".harness/verify/gate.json", '{\n  "mode": "off"\n}\n');
  assertStopAllow(
    "antigravity",
    runHook(cwd, STOP_HOOK, "antigravity", {
      conversationId: "off-1",
      cwd,
      terminationReason: "NO_TOOL_CALL",
    }),
  );
});

test("triggers uses --no-renames and merge-base so moves are caught and upstream main edits do not pollute branches", (t) => {
  const { cwd } = createFixtureRepo(t);
  pass(runCmd(cwd, "git", ["checkout", "-qb", "feat/docs-only"]));
  setFile(cwd, "README.md", "# Docs branch edit\n");

  // Advance main with a locked gate edit after the branch was cut.
  pass(runCmd(cwd, "git", ["checkout", "-q", "main"]));
  setFile(cwd, ".harness/verify/gate.json", '{\n  "mode": "observe"\n}\n');
  pass(runCmd(cwd, "git", ["add", ".harness/verify/gate.json"]));
  gitCommit(cwd, "chore: upstream main gate edit");

  // Switching back to feat/docs-only should diff against merge-base, not falsely flag main's gate edit.
  pass(runCmd(cwd, "git", ["checkout", "-q", "feat/docs-only"]));
  setFile(cwd, "README.md", "# Docs branch edit\n");
  const docsOut = pass(runVerify(cwd, "triggers", "--base", "main")).stdout;
  assert.match(docsOut, /^SCOPE: non-runtime$/m);
  assert.match(docsOut, /^LOCKED-GATE-FILES: none$/m);

  // Moving a runtime file to a non-runtime path must still report the old runtime source path (--no-renames).
  pass(runCmd(cwd, "git", ["mv", "src/index.ts", "docs-moved.txt"]));
  const movedRuntimeOut = pass(
    runVerify(cwd, "triggers", "--base", "main"),
  ).stdout;
  assert.match(movedRuntimeOut, /^SCOPE: runtime$/m);
  assert.match(movedRuntimeOut, /src\/index\.ts/);

  // Moving a locked gate file out of .harness/verify/ must still trigger locked-gate failure (--no-renames).
  pass(
    runCmd(cwd, "git", [
      "mv",
      ".harness/verify/gate.json",
      "docs-old-gate.txt",
    ]),
  );
  fail(
    runVerify(cwd, "triggers", "--base", "main"),
    /FAIL locked gate file changed: \.harness\/verify\/gate\.json/,
  );
});

test("stamp rejects 0-byte proofs and verifyStatus rejects unstamped extra proofs or .verify symlinks", (t) => {
  const { cwd } = createFixtureRepo(t);
  pass(runCmd(cwd, "git", ["checkout", "-qb", "docs/proof-checks"]));
  setFile(cwd, "README.md", "# Proof check\n");
  const fp12 = computeTreeFingerprint(cwd);

  writeValidEvidence(cwd, {
    fp12,
    scope: "non-runtime",
    triggered: ["- secrets-and-proof: pass — ok"],
    e2e: `non-runtime doc update; proof in .verify/proof/${fp12}/out.txt`,
    proofFile: "out.txt",
    proofContent: "ok\n",
  });
  // Add an extra 0-byte proof file -> stamp must reject.
  setFile(cwd, `.verify/proof/${fp12}/empty.txt`, "");
  fail(runVerify(cwd, "stamp"), /empty \(0 bytes\)/);
  rmSync(join(cwd, `.verify/proof/${fp12}/empty.txt`));

  // Stamp cleanly, then drop an unstamped extra file -> verifyStatus must fail.
  pass(runVerify(cwd, "stamp"));
  assert.equal(verifyStatus(cwd).ok, true);
  setFile(cwd, `.verify/proof/${fp12}/extra.txt`, "sneaky\n");
  const afterExtra = verifyStatus(cwd);
  assert.equal(afterExtra.ok, false);
  assert.match(afterExtra.reasons.join(" "), /Unstamped proof file/);
  rmSync(join(cwd, `.verify/proof/${fp12}/extra.txt`));
  assert.equal(verifyStatus(cwd).ok, true);

  // Symlink inside .verify/proof/<fp12>/ is rejected on POSIX.
  if (process.platform !== "win32") {
    symlinkSync(
      join(cwd, "README.md"),
      join(cwd, `.verify/proof/${fp12}/link.txt`),
    );
    const afterLink = verifyStatus(cwd);
    assert.equal(afterLink.ok, false);
    assert.match(afterLink.reasons.join(" "), /Symlink is not allowed/);
  }
});

test("pre-tool-gate closes subshell/brace/subcommand/-u/stale-index/case-insensitive stamp bypasses without breaking read-only tools", (t) => {
  const { cwd } = createFixtureRepo(t);
  pass(runCmd(cwd, "git", ["checkout", "-qb", "feat/hardened-gate"]));
  setFile(cwd, "README.md", "# Hardened\n");
  const fp12 = computeTreeFingerprint(cwd);

  // Read-only commands inspecting stamp are ALLOWED; case-insensitive writes are DENIED.
  for (const allowedRead of [
    "jq . .verify/.verify-stamp.json",
    "cat .verify/.verify-stamp.json 2>/dev/null",
    "node scripts/verify-check.mjs status && cat .verify/.verify-stamp.json",
  ]) {
    assertPreToolAllow(
      "claude",
      runHook(
        cwd,
        PRE_TOOL_HOOK,
        "claude",
        makeToolPayload("claude", {
          toolName: "Bash",
          command: allowedRead,
          cwd,
        }),
      ),
    );
  }
  assertPreToolDeny(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: "echo '{}' > .verify/.VERIFY-STAMP.JSON",
        cwd,
      }),
    ),
    /\.verify-stamp\.json/,
  );
  // apply_patch mentioning .verify/.verify-stamp.json only in docs prose is ALLOWED.
  assertPreToolAllow(
    "codex",
    runHook(cwd, PRE_TOOL_HOOK, "codex", {
      session_id: "sess-prose",
      cwd,
      hook_event_name: "PreToolUse",
      tool_name: "apply_patch",
      tool_input: {
        patch:
          "*** Begin Patch\n*** Update File: README.md\n@@\n+Never edit .verify/.verify-stamp.json directly.\n*** End Patch",
      },
    }),
  );

  // Unverified commits inside subshells, braces, $(), backticks, bash -ec, exec, env -u, and Codex argv/cmd are DENIED.
  for (const bypassCmd of [
    '(git commit -m "bypass")',
    '{ git commit -m "bypass"; }',
    'echo "$(git commit -m bypass)"',
    "echo `git commit -m bypass`",
    'bash -ec "git commit -m bypass"',
    'exec git commit -m "bypass"',
    'env -u GIT_DIR git commit -m "bypass"',
  ]) {
    assertPreToolDeny(
      "claude",
      runHook(
        cwd,
        PRE_TOOL_HOOK,
        "claude",
        makeToolPayload("claude", {
          toolName: "Bash",
          command: bypassCmd,
          cwd,
        }),
      ),
      /not PASS/,
    );
  }
  // Codex shell argv array & exec_command cmd field.
  assertPreToolDeny(
    "codex",
    runHook(cwd, PRE_TOOL_HOOK, "codex", {
      session_id: "sess-argv",
      cwd,
      hook_event_name: "PreToolUse",
      tool_name: "shell",
      tool_input: { command: ["git", "commit", "-m", "bypass"] },
    }),
    /not PASS/,
  );
  assertPreToolDeny(
    "codex",
    runHook(cwd, PRE_TOOL_HOOK, "codex", {
      session_id: "sess-cmd",
      cwd,
      hook_event_name: "PreToolUse",
      tool_name: "exec_command",
      tool_input: { cmd: 'git commit -m "bypass"' },
    }),
    /not PASS/,
  );

  // Mint valid PASS stamp, then test -u --no-verify, --no-ver, trailer position, subshell allow, --trailer, and stale index.
  writeValidEvidence(cwd, {
    fp12,
    scope: "non-runtime",
    triggered: ["- secrets-and-proof: pass — ok"],
    e2e: `non-runtime doc update; proof in .verify/proof/${fp12}/out.txt`,
    proofFile: "out.txt",
    proofContent: "ok\n",
  });
  pass(runVerify(cwd, "stamp"));
  const { verifiedBy } = verifyStatus(cwd);

  // -u --no-verify and --no-ver prefix MUST be denied even with valid stamp + trailer!
  for (const noVerifyCmd of [
    `git commit -u --no-verify -m "docs: ok" -m "Verified-by: ${verifiedBy}"`,
    `git commit --no-ver -m "docs: ok" -m "Verified-by: ${verifiedBy}"`,
  ]) {
    assertPreToolDeny(
      "claude",
      runHook(
        cwd,
        PRE_TOOL_HOOK,
        "claude",
        makeToolPayload("claude", {
          toolName: "Bash",
          command: noVerifyCmd,
          cwd,
        }),
      ),
      /--no-verify/,
    );
  }

  // Non-trailer prose after Verified-by must be denied.
  assertPreToolDeny(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: `git commit -m "docs: ok" -m "Verified-by: ${verifiedBy}" -m "Trailing prose breaks trailer"`,
        cwd,
      }),
    ),
    /final trailer line/,
  );

  // Valid subshell commit and --trailer commit are ALLOWED!
  for (const goodCmd of [
    `(git add -A && git commit -m "docs: subshell" -m "Verified-by: ${verifiedBy}")`,
    `git add -A && git commit -m "docs: trailer flag" --trailer "Verified-by: ${verifiedBy}"`,
  ]) {
    assertPreToolAllow(
      "claude",
      runHook(
        cwd,
        PRE_TOOL_HOOK,
        "claude",
        makeToolPayload("claude", { toolName: "Bash", command: goodCmd, cwd }),
      ),
    );
  }

  // Stale index: stage README.md, edit it further on disk, re-stamp for the newer working tree -> plain git commit DENIED, git add && git commit ALLOWED.
  pass(runCmd(cwd, "git", ["add", "README.md"]));
  setFile(cwd, "README.md", "# Hardened v2 (unstaged)\n");
  const fpStale = computeTreeFingerprint(cwd);
  writeValidEvidence(cwd, {
    fp12: fpStale,
    scope: "non-runtime",
    triggered: ["- secrets-and-proof: pass — ok"],
    e2e: `non-runtime doc update; proof in .verify/proof/${fpStale}/out.txt`,
    proofFile: "out.txt",
    proofContent: "ok\n",
  });
  pass(runVerify(cwd, "stamp"));
  const staleStatus = verifyStatus(cwd);

  assertPreToolDeny(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: `git commit -m "docs: stale" -m "Verified-by: ${staleStatus.verifiedBy}"`,
        cwd,
      }),
    ),
    /stale index/,
  );
  assertPreToolAllow(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: `git commit -am "docs: stage all\n\nVerified-by: ${staleStatus.verifiedBy}"`,
        cwd,
      }),
    ),
  );
});

test("stop-gate allows Antigravity fullyIdle=false, allows clean revert after blocked attempt, and writes BLOCKED evidence on 4th escalation", (t) => {
  const { cwd } = createFixtureRepo(t);
  setFile(cwd, "README.md", "# Temporary edit\n");

  // Antigravity fullyIdle: false allows stop while background task runs.
  assertStopAllow(
    "antigravity",
    runHook(cwd, STOP_HOOK, "antigravity", {
      conversationId: "bg-1",
      cwd,
      terminationReason: "NO_TOOL_CALL",
      fullyIdle: false,
    }),
  );

  // Trigger attempt 1/3 (creates session with baselineFp12: null), then revert edits cleanly -> stop allowed & counter reset!
  const revertSid = "revert-clean";
  assertStopBlock(
    "claude",
    runHook(cwd, STOP_HOOK, "claude", { session_id: revertSid, cwd }),
    /attempt 1\/3/,
  );
  pass(runCmd(cwd, "git", ["checkout", "--", "README.md"]));
  assertStopAllow(
    "claude",
    runHook(cwd, STOP_HOOK, "claude", { session_id: revertSid, cwd }),
  );
  assert.equal(
    JSON.parse(readText(cwd, `.verify/sessions/${revertSid}.json`))
      .stopAttempts,
    0,
  );

  // 4th escalation writes minimal VERDICT: BLOCKED evidence.md for liveFp12.
  setFile(cwd, "README.md", "# Escalation edit\n");
  const escFp = computeTreeFingerprint(cwd);
  const escSid = "esc-evidence";
  for (let i = 1; i <= 3; i++) {
    assertStopBlock(
      "codex",
      runHook(cwd, STOP_HOOK, "codex", { session_id: escSid, cwd }),
      new RegExp(`attempt ${i}/3`),
    );
  }
  assertStopAllow(
    "codex",
    runHook(cwd, STOP_HOOK, "codex", { session_id: escSid, cwd }),
  );
  const evidence = readText(cwd, ".verify/evidence.md");
  assert.match(evidence, new RegExp(`^TREE-FINGERPRINT: ${escFp}$`, "m"));
  assert.match(evidence, /^VERDICT: BLOCKED$/m);
});
