import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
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
  computeIndexFingerprint,
  computeProjectedWorktreeFingerprint,
  computeTreeFingerprint,
  loadEffectiveChecks,
  scanForSecrets,
  verifyStatus,
  writeBlockedEscalation,
} from "./verify-check.mjs";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const emptyHooks = mkdtempSync(join(tmpdir(), "Console verify empty hooks "));
const emptyExcludes = join(emptyHooks, "empty-excludes");
writeFileSync(emptyExcludes, "");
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
  env.GIT_CONFIG_COUNT = String(entry + 2);
  env["GIT_CONFIG_KEY_" + entry] = "core.hooksPath";
  env["GIT_CONFIG_VALUE_" + entry] = emptyHooks;
  env["GIT_CONFIG_KEY_" + (entry + 1)] = "core.excludesFile";
  env["GIT_CONFIG_VALUE_" + (entry + 1)] = emptyExcludes;
  const cmdArgs =
    program === "git"
      ? [
          "-c",
          "core.hooksPath=" + emptyHooks,
          "-c",
          "core.excludesFile=" + emptyExcludes,
          ...args,
        ]
      : args;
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
  pass(runCmd(cwd, "git", ["config", "core.excludesFile", emptyExcludes]));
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
    e2e = `Ran Playwright E2E against Mock Edge at http://127.0.0.1:3100 (2 passed, 0 failed); proof in .verify/proof/${fp12}/e2e.log`,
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
  // Stage verified working tree so plain git commit forms commit the exact verified fp2.
  pass(runCmd(cwd, "git", ["add", "-A"]));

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
      terminationReason: "USER_CANCELED",
      cwd,
    }),
  );

  // 3-round escalation across all 3 hosts when dirty & unverified (each host escalates a fresh unverified fp12).
  let latestDirtyFp = dirtyFp;
  for (const host of HOSTS) {
    setFile(cwd, "README.md", `# Dirty for ${host}\n`);
    latestDirtyFp = computeTreeFingerprint(cwd);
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

    // 4th stop escalates to NEEDS-HUMAN.md, mints BLOCKED stamp, resets stopAttempts to 0, and allows stop!
    assertStopAllow(host, runHook(cwd, STOP_HOOK, host, payload));
    const sessionState = JSON.parse(
      readText(cwd, `.verify/sessions/${sid}.json`),
    );
    assert.equal(sessionState.stopAttempts, 0);
    const needsHuman = readText(cwd, ".verify/NEEDS-HUMAN.md");
    assert.match(needsHuman, new RegExp(`Session: ${sid}`));
    assert.match(needsHuman, new RegExp(`Tree fingerprint: ${latestDirtyFp}`));
    const escalatedStatus = verifyStatus(cwd);
    assert.equal(escalatedStatus.ok, true);
    assert.equal(escalatedStatus.verdict, "BLOCKED");
    assert.equal(escalatedStatus.fp12, latestDirtyFp);

    // 5th stop on the same escalated fp12 is immediately allowed without re-entering attempt 1/3!
    assertStopAllow(host, runHook(cwd, STOP_HOOK, host, payload));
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
    fp12: latestDirtyFp,
    scope: "non-runtime",
    triggered: ["- secrets-and-proof: pass — ok"],
    e2e: `non-runtime doc update; proof in .verify/proof/${latestDirtyFp}/out.txt`,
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

test("computeTreeFingerprint and computeIndexFingerprint are mode- and symlink-aware", (t) => {
  const { cwd } = createFixtureRepo(t);
  pass(runCmd(cwd, "git", ["checkout", "-qb", "feat/mode-fp"]));

  // Clean repo: working tree fingerprint and index fingerprint match.
  assert.equal(computeIndexFingerprint(cwd), computeTreeFingerprint(cwd));

  // Unstaged edit causes index fingerprint to diverge; git add brings them back into sync.
  setFile(cwd, "README.md", "# Edited\n");
  assert.notEqual(computeIndexFingerprint(cwd), computeTreeFingerprint(cwd));
  pass(runCmd(cwd, "git", ["add", "README.md"]));
  assert.equal(computeIndexFingerprint(cwd), computeTreeFingerprint(cwd));

  if (process.platform !== "win32") {
    // Executable mode change (100644 -> 100755) changes fp12 and matches index after git add.
    setFile(cwd, "tool.sh", "#!/bin/sh\necho hi\n");
    pass(runCmd(cwd, "git", ["add", "tool.sh"]));
    const fpRegular = computeTreeFingerprint(cwd);
    assert.equal(computeIndexFingerprint(cwd), fpRegular);

    chmodSync(join(cwd, "tool.sh"), 0o755);
    const fpExec = computeTreeFingerprint(cwd);
    assert.notEqual(fpExec, fpRegular);
    assert.notEqual(computeIndexFingerprint(cwd), fpExec);
    pass(runCmd(cwd, "git", ["add", "tool.sh"]));
    assert.equal(computeIndexFingerprint(cwd), fpExec);

    // Regular file with content "README.md" vs symlink pointing to "README.md" produce distinct fp12s (100644 vs 120000).
    setFile(cwd, "target-or-link", "README.md");
    pass(runCmd(cwd, "git", ["add", "target-or-link"]));
    const fpRegularText = computeTreeFingerprint(cwd);
    assert.equal(computeIndexFingerprint(cwd), fpRegularText);

    unlinkSync(join(cwd, "target-or-link"));
    symlinkSync("README.md", join(cwd, "target-or-link"));
    const fpSymlink = computeTreeFingerprint(cwd);
    assert.notEqual(fpSymlink, fpRegularText);
    pass(runCmd(cwd, "git", ["add", "target-or-link"]));
    assert.equal(computeIndexFingerprint(cwd), fpSymlink);
  }
});

test("scanForSecrets catches secrets staged in index even after removal from working tree", (t) => {
  const { cwd } = createFixtureRepo(t);
  pass(runCmd(cwd, "git", ["checkout", "-qb", "feat/staged-secret"]));

  const fakeGhToken = "ghp_" + "1234567890abcdefghij1234567890";
  setFile(cwd, "README.md", `# Secret\ntoken=${fakeGhToken}\n`);
  pass(runCmd(cwd, "git", ["add", "README.md"]));
  // Remove secret only from working tree, leaving it staged in the index!
  setFile(cwd, "README.md", "# Clean working tree\n");

  const fp12 = computeTreeFingerprint(cwd);
  const findings = scanForSecrets(cwd, "main", fp12);
  assert.ok(
    findings.some((f) => /git diff --cached.*GitHub classic token/.test(f)),
    `expected staged secret finding, got: ${findings.join("; ")}`,
  );

  writeValidEvidence(cwd, {
    fp12,
    scope: "non-runtime",
    triggered: ["- secrets-and-proof: pass — scanned"],
    e2e: `non-runtime doc update; proof in .verify/proof/${fp12}/out.txt`,
    proofFile: "out.txt",
    proofContent: "ok\n",
  });
  fail(
    runVerify(cwd, "stamp"),
    /Secret scan failed \(git diff --cached: detected GitHub classic token\)/,
  );
});

test("runtime E2E validation strips proof paths and requires keyword plus outcome phrase", (t) => {
  const { cwd } = createFixtureRepo(t);
  pass(runCmd(cwd, "git", ["checkout", "-qb", "feat/e2e-prose"]));
  setFile(cwd, "src/index.ts", "export const ok = 42;\n");
  const fp12 = computeTreeFingerprint(cwd);
  const triggered = [
    "- probe-ratchet: pass — checked",
    "- secrets-and-proof: pass — checked",
  ];

  // Spoofed via proof filename `e2e.log` alone -> rejected.
  writeValidEvidence(cwd, {
    fp12,
    scope: "runtime",
    triggered,
    e2e: `Saved lint output to .verify/proof/${fp12}/e2e.log`,
  });
  fail(runVerify(cwd, "stamp"), /outside proof file paths/);

  // Runtime keyword without outcome phrase -> rejected.
  writeValidEvidence(cwd, {
    fp12,
    scope: "runtime",
    triggered,
    e2e: `Playwright .verify/proof/${fp12}/e2e.log`,
  });
  fail(runVerify(cwd, "stamp"), /observed verification outcome/);

  // Outcome phrase without runtime E2E keyword -> rejected.
  writeValidEvidence(cwd, {
    fp12,
    scope: "runtime",
    triggered,
    e2e: `Passed unit checks; proof in .verify/proof/${fp12}/e2e.log`,
  });
  fail(runVerify(cwd, "stamp"), /real-app or Playwright verification/);

  // Runtime keyword + observed outcome outside proof path -> accepted.
  writeValidEvidence(cwd, {
    fp12,
    scope: "runtime",
    triggered,
    e2e: `Exercised Mock Edge at http://127.0.0.1:3100 and observed 3 passed; proof in .verify/proof/${fp12}/e2e.log`,
  });
  pass(runVerify(cwd, "stamp"));
});

test("verifyStatus binds PASS stamp to default-base branch scope, locked gate files, and triggered checks", (t) => {
  const { cwd } = createFixtureRepo(t);
  pass(runCmd(cwd, "git", ["checkout", "-qb", "feat/base-head-bypass"]));

  // Commit a runtime API route on the branch.
  setFile(
    cwd,
    "src/app/api/health/route.ts",
    "export function GET() { return new Response('ok'); }\n",
  );
  pass(runCmd(cwd, "git", ["add", "."]));
  gitCommit(cwd, "feat: add health route");

  // Edit a non-runtime doc and attempt `stamp --base HEAD` with non-runtime evidence.
  setFile(cwd, "README.md", "# Docs tweak\n");
  const fp12 = computeTreeFingerprint(cwd);
  writeValidEvidence(cwd, {
    fp12,
    scope: "non-runtime",
    triggered: ["- secrets-and-proof: pass — ok"],
    e2e: `non-runtime doc update; proof in .verify/proof/${fp12}/out.txt`,
    proofFile: "out.txt",
    proofContent: "ok\n",
  });
  pass(runVerify(cwd, "stamp", "--base", "HEAD"));

  // verifyStatus MUST fail under default base (`main`) because branch has runtime scope and missing triggered checks!
  const status = verifyStatus(cwd);
  assert.equal(status.ok, false);
  const reasonText = status.reasons.join(" ");
  assert.match(reasonText, /non-runtime.*runtime paths under default base/);
  assert.match(reasonText, /missing triggered check.*platform-boundary/);
  assert.match(reasonText, /ui-fidelity/);
  fail(runVerify(cwd, "status"), /default base/);

  // Locked gate file committed on branch cannot be bypassed via `stamp --base HEAD` either.
  setFile(cwd, ".harness/verify/gate.json", '{\n  "mode": "enforce"\n}\n ');
  pass(runCmd(cwd, "git", ["add", ".harness/verify/gate.json"]));
  gitCommit(cwd, "chore: gate tweak");

  setFile(cwd, "README.md", "# Docs tweak 2\n");
  const fpGate = computeTreeFingerprint(cwd);
  writeValidEvidence(cwd, {
    fp12: fpGate,
    scope: "runtime",
    triggered: [
      "- platform-boundary: pass — ok",
      "- ui-fidelity: pass — ok",
      "- secrets-and-proof: pass — ok",
    ],
  });
  pass(runVerify(cwd, "stamp", "--base", "HEAD"));
  const gateStatus = verifyStatus(cwd);
  assert.equal(gateStatus.ok, false);
  assert.match(
    gateStatus.reasons.join(" "),
    /Locked gate file\(s\) changed under default base without gate-change authorization/,
  );
});

test("pre-tool-gate handles PowerShell, apply_patch Move to:, --dry-run, standalone trailer, --trailer =, and formatted printf", (t) => {
  const { cwd } = createFixtureRepo(t);
  pass(runCmd(cwd, "git", ["checkout", "-qb", "feat/pretool-fixes"]));
  setFile(cwd, "README.md", "# Pre-tool fixes\n");
  const fp12 = computeTreeFingerprint(cwd);

  // Claude PowerShell tool: denies stamp writes and unverified commits.
  assertPreToolDeny(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "PowerShell",
        command: "Set-Content .verify/.verify-stamp.json '{}'",
        cwd,
      }),
    ),
    /\.verify-stamp\.json/,
  );
  assertPreToolDeny(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "PowerShell",
        command: 'git commit -m "docs: unverified"',
        cwd,
      }),
    ),
    /not PASS/,
  );

  // Codex apply_patch `*** Move to:` targeting stamp is denied!
  assertPreToolDeny(
    "codex",
    runHook(cwd, PRE_TOOL_HOOK, "codex", {
      session_id: "sess-move-to",
      cwd,
      hook_event_name: "PreToolUse",
      tool_name: "apply_patch",
      tool_input: {
        patch:
          "*** Begin Patch\n*** Update File: README.md\n*** Move to: .verify/.verify-stamp.json\n*** End Patch",
      },
    }),
    /\.verify-stamp\.json/,
  );

  // `git commit --dry-run` is allowed as a preview even without a PASS stamp; `-n` is still denied!
  assertPreToolAllow(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: 'git commit --dry-run -m "preview"',
        cwd,
      }),
    ),
  );
  assertPreToolDeny(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: 'git commit -n -m "not dry run"',
        cwd,
      }),
    ),
    /--no-verify/,
  );

  // Mint valid PASS stamp and stage changes.
  writeValidEvidence(cwd, {
    fp12,
    scope: "non-runtime",
    triggered: ["- secrets-and-proof: pass — ok"],
    e2e: `non-runtime doc update; proof in .verify/proof/${fp12}/out.txt`,
    proofFile: "out.txt",
    proofContent: "ok\n",
  });
  pass(runVerify(cwd, "stamp"));
  pass(runCmd(cwd, "git", ["add", "-A"]));
  const { verifiedBy } = verifyStatus(cwd);

  // Claude PowerShell allows valid verified commit.
  assertPreToolAllow(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "PowerShell",
        command: `git commit -m "docs: pwsh ok" -m "Verified-by: ${verifiedBy}"`,
        cwd,
      }),
    ),
  );

  // Indented RFC822 continuation line must NOT satisfy standalone Verified-by trailer!
  assertPreToolDeny(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: `git commit -m "docs: spoof" -m "Notes: something\n  Verified-by: ${verifiedBy}"`,
        cwd,
      }),
    ),
    /final trailer line/,
  );

  // `--trailer "Verified-by=..."` splits on `=` before `:` inside `fp:...` and is allowed!
  assertPreToolAllow(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: `git commit -m "docs: eq trailer" --trailer "Verified-by=${verifiedBy}"`,
        cwd,
      }),
    ),
  );

  // Formatted `printf '%s\n' ... | git commit -F -` is parsed and allowed!
  assertPreToolAllow(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: `printf '%s\\n' "docs: printf commit" "" "Verified-by: ${verifiedBy}" | git commit -F -`,
        cwd,
      }),
    ),
  );
});

test("pre-tool-gate blocks same-command mutations, partial staging, -a with untracked files, and mismatched pathspecs", (t) => {
  const { cwd } = createFixtureRepo(t);
  pass(runCmd(cwd, "git", ["checkout", "-qb", "feat/commit-tree-match"]));

  // Create tracked file a.md and b.md in baseline commit for this branch.
  setFile(cwd, "a.md", "a v1\n");
  setFile(cwd, "b.md", "b v1\n");
  pass(runCmd(cwd, "git", ["add", "a.md", "b.md"]));
  gitCommit(cwd, "docs: add a and b");

  // Stage a.md v2, then edit a.md to v3 and b.md to v2, plus add untracked c.md.
  setFile(cwd, "a.md", "a v2\n");
  pass(runCmd(cwd, "git", ["add", "a.md"]));
  setFile(cwd, "a.md", "a v3\n");
  setFile(cwd, "b.md", "b v2\n");
  setFile(cwd, "c.md", "c untracked\n");

  const fp12 = computeTreeFingerprint(cwd);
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

  // 1) Same-command file mutation before git commit is denied.
  assertPreToolDeny(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: `echo hack >> a.md && git add -A && git commit -m "docs: mutate" -m "Verified-by: ${verifiedBy}"`,
        cwd,
      }),
    ),
    /Do not mutate files in the same shell call as git commit/,
  );

  // 2) `git add b.md && git commit` leaves stale a.md (v2) in index and omits untracked c.md -> denied!
  assertPreToolDeny(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: `git add b.md && git commit -m "docs: partial" -m "Verified-by: ${verifiedBy}"`,
        cwd,
      }),
    ),
    /differs from verified working tree/,
  );

  // 3) `git commit -a` omits untracked stamped file c.md -> denied!
  assertPreToolDeny(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: `git commit -a -m "docs: commit -a" -m "Verified-by: ${verifiedBy}"`,
        cwd,
      }),
    ),
    /differs from verified working tree/,
  );

  // 4) Explicit pathspec `git commit a.md` omits b.md and c.md -> denied!
  assertPreToolDeny(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: `git commit a.md -m "docs: pathspec" -m "Verified-by: ${verifiedBy}"`,
        cwd,
      }),
    ),
    /differs from verified working tree/,
  );

  // 5) Benign pre-commit commands + `git add -A && git commit` produces exact fp12 -> ALLOWED!
  assertPreToolAllow(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: `node scripts/verify-check.mjs status && git status && git add -A && git commit -m "docs: full" -m "Verified-by: ${verifiedBy}"`,
        cwd,
      }),
    ),
  );
});

test("stop-gate catches staged rename into .verify, backs up malformed evidence.md, and mints durable BLOCKED stamp", (t) => {
  const { cwd } = createFixtureRepo(t);
  pass(runCmd(cwd, "git", ["checkout", "-qb", "feat/stop-fixes"]));

  // Staged rename of tracked file into .verify/ must still count as dirty worktree (--no-renames).
  mkdirSync(join(cwd, ".verify"), { recursive: true });
  pass(runCmd(cwd, "git", ["mv", "README.md", ".verify/moved-readme.md"]));
  assertStopBlock(
    "claude",
    runHook(cwd, STOP_HOOK, "claude", { session_id: "rename-sess", cwd }),
    /attempt 1\/3/,
  );

  // Reset rename and test malformed evidence.md backup + durable BLOCKED stamp on 4th stop.
  pass(runCmd(cwd, "git", ["reset", "--hard", "HEAD"]));
  setFile(cwd, "README.md", "# Escalation malformed evidence\n");
  const escFp = computeTreeFingerprint(cwd);
  const malformedRaw = "VERDICT: PASS\nVERDICT: FAIL\n";
  setFile(cwd, ".verify/evidence.md", malformedRaw);

  const sid = "malformed-esc";
  for (let i = 1; i <= 3; i++) {
    assertStopBlock(
      "codex",
      runHook(cwd, STOP_HOOK, "codex", { session_id: sid, cwd }),
      new RegExp(`attempt ${i}/3`),
    );
  }
  assertStopAllow(
    "codex",
    runHook(cwd, STOP_HOOK, "codex", { session_id: sid, cwd }),
  );

  // Malformed evidence.md was backed up, valid BLOCKED evidence + stamp minted!
  assert.equal(readText(cwd, ".verify/evidence.malformed.md"), malformedRaw);
  const status = verifyStatus(cwd);
  assert.equal(status.ok, true);
  assert.equal(status.verdict, "BLOCKED");
  assert.equal(status.fp12, escFp);

  // Repeated stop on the same fp12 is immediately allowed (no loop back to 1/3).
  assertStopAllow(
    "codex",
    runHook(cwd, STOP_HOOK, "codex", { session_id: sid, cwd }),
  );

  // BLOCKED stamp NEVER allows git commit!
  assertPreToolDeny(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: `git add -A && git commit -m "docs: blocked commit" -m "Verified-by: ${status.verifiedBy}"`,
        cwd,
      }),
    ),
    /not PASS/,
  );

  // Editing a file changes fp12 -> BLOCKED stamp automatically invalidates -> stop-gate blocks again!
  setFile(cwd, "README.md", "# Changed after escalation\n");
  assertStopBlock(
    "codex",
    runHook(cwd, STOP_HOOK, "codex", { session_id: sid, cwd }),
    /attempt 1\/3/,
  );

  // Direct writeBlockedEscalation export works standalone too.
  const newFp = computeTreeFingerprint(cwd);
  const blockedStamp = writeBlockedEscalation(cwd, {
    fp12: newFp,
    scope: "non-runtime",
    reason: "External service unavailable",
  });
  assert.equal(blockedStamp.verdict, "BLOCKED");
  assert.equal(verifyStatus(cwd).ok, true);
  assert.equal(verifyStatus(cwd).verdict, "BLOCKED");
});

test("pre-tool-gate denies mutating redirect on git commit itself while allowing 2>/dev/null", (t) => {
  const { cwd } = createFixtureRepo(t);
  pass(runCmd(cwd, "git", ["checkout", "-qb", "feat/commit-redirect"]));
  setFile(cwd, "a.md", "hello\n");
  pass(runCmd(cwd, "git", ["add", "a.md"]));
  const fp12 = computeTreeFingerprint(cwd);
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

  // Mutating redirect attached directly to git commit must be denied.
  assertPreToolDeny(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: `git commit -a -m "docs: redir" -m "Verified-by: ${verifiedBy}" > a.md`,
        cwd,
      }),
    ),
    /Do not mutate files in the same shell call as git commit/,
  );

  // Non-mutating redirect like 2>/dev/null remains allowed.
  assertPreToolAllow(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: `git commit -m "docs: ok" -m "Verified-by: ${verifiedBy}" 2>/dev/null`,
        cwd,
      }),
    ),
  );
});

test("pre-tool-gate handles subdirectory --full-name pathspecs, staged deletions, and --literal-pathspecs", (t) => {
  const { cwd } = createFixtureRepo(t);
  pass(runCmd(cwd, "git", ["checkout", "-qb", "feat/pathspecs-replay"]));
  setFile(cwd, "docs/guide.md", "# Guide v1\n");
  setFile(cwd, "docs/keep.md", "# Keep\n");
  setFile(cwd, "note[1].md", "bracket v1\n");
  setFile(cwd, "note1.md", "plain v1\n");
  pass(
    runCmd(cwd, "git", [
      "--literal-pathspecs",
      "add",
      "--",
      "docs/guide.md",
      "docs/keep.md",
      "note[1].md",
      "note1.md",
    ]),
  );
  gitCommit(cwd, "docs: add guide and notes");

  // 1) Staged deletion committed via explicit pathspec from subdirectory `docs/`.
  pass(runCmd(cwd, "git", ["rm", "-q", "docs/guide.md"]));
  const fpDel = computeTreeFingerprint(cwd);
  writeValidEvidence(cwd, {
    fp12: fpDel,
    scope: "non-runtime",
    triggered: ["- secrets-and-proof: pass — ok"],
    e2e: `non-runtime doc update; proof in .verify/proof/${fpDel}/out.txt`,
    proofFile: "out.txt",
    proofContent: "ok\n",
  });
  pass(runVerify(cwd, "stamp"));
  const { verifiedBy: verifiedDel } = verifyStatus(cwd);

  assertPreToolAllow(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: `git commit guide.md -m "docs: remove guide" -m "Verified-by: ${verifiedDel}"`,
        cwd: join(cwd, "docs"),
      }),
    ),
  );

  // Restore docs/guide.md and also verify modified file commit via explicit pathspec from `docs/`.
  pass(runCmd(cwd, "git", ["reset", "--hard", "HEAD"]));
  setFile(cwd, "docs/guide.md", "# Guide v2\n");
  const fpSubMod = computeTreeFingerprint(cwd);
  writeValidEvidence(cwd, {
    fp12: fpSubMod,
    scope: "non-runtime",
    triggered: ["- secrets-and-proof: pass — ok"],
    e2e: `non-runtime doc update; proof in .verify/proof/${fpSubMod}/out.txt`,
    proofFile: "out.txt",
    proofContent: "ok\n",
  });
  pass(runVerify(cwd, "stamp"));
  const { verifiedBy: verifiedSubMod } = verifyStatus(cwd);

  assertPreToolAllow(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: `git commit guide.md -m "docs: update guide" -m "Verified-by: ${verifiedSubMod}"`,
        cwd: join(cwd, "docs"),
      }),
    ),
  );

  // Restore docs/guide.md for literal pathspec tests.
  pass(runCmd(cwd, "git", ["reset", "--hard", "HEAD"]));

  // 2) Literal pathspec: only note[1].md changed -> committing ':(literal)note[1].md' or --literal-pathspecs 'note[1].md' stages note[1].md literally -> ALLOWED.
  setFile(cwd, "note[1].md", "bracket v2\n");
  const fpBracketOnly = computeTreeFingerprint(cwd);
  writeValidEvidence(cwd, {
    fp12: fpBracketOnly,
    scope: "non-runtime",
    triggered: ["- secrets-and-proof: pass — ok"],
    e2e: `non-runtime doc update; proof in .verify/proof/${fpBracketOnly}/out.txt`,
    proofFile: "out.txt",
    proofContent: "ok\n",
  });
  pass(runVerify(cwd, "stamp"));
  const { verifiedBy: verifiedBracket } = verifyStatus(cwd);

  assertPreToolAllow(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: `git commit -m "docs: bracket literal" -m "Verified-by: ${verifiedBracket}" -- ':(literal)note[1].md'`,
        cwd,
      }),
    ),
  );

  assertPreToolAllow(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: `git --literal-pathspecs commit -m "docs: bracket literal flag" -m "Verified-by: ${verifiedBracket}" -- 'note[1].md'`,
        cwd,
      }),
    ),
  );

  assertPreToolAllow(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: `git --literal-pathspecs add -- 'note[1].md' && git commit -m "docs: bracket literal add" -m "Verified-by: ${verifiedBracket}"`,
        cwd,
      }),
    ),
  );

  // 3) Literal pathspec: note[1].md clean, note1.md modified -> committing ':(literal)note[1].md' or --literal-pathspecs 'note[1].md' must NOT match note1.md -> DENIED.
  pass(runCmd(cwd, "git", ["reset", "--hard", "HEAD"]));
  setFile(cwd, "note1.md", "plain v2\n");
  const fpPlainModified = computeTreeFingerprint(cwd);
  writeValidEvidence(cwd, {
    fp12: fpPlainModified,
    scope: "non-runtime",
    triggered: ["- secrets-and-proof: pass — ok"],
    e2e: `non-runtime doc update; proof in .verify/proof/${fpPlainModified}/out.txt`,
    proofFile: "out.txt",
    proofContent: "ok\n",
  });
  pass(runVerify(cwd, "stamp"));
  const { verifiedBy: verifiedPlain } = verifyStatus(cwd);

  assertPreToolDeny(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: `git commit -m "docs: must not stage note1" -m "Verified-by: ${verifiedPlain}" -- ':(literal)note[1].md'`,
        cwd,
      }),
    ),
    /differs from verified working tree/,
  );

  assertPreToolDeny(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: `git --literal-pathspecs commit -m "docs: must not stage note1 flag" -m "Verified-by: ${verifiedPlain}" -- 'note[1].md'`,
        cwd,
      }),
    ),
    /differs from verified working tree/,
  );

  assertPreToolDeny(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: `git --literal-pathspecs add -- 'note[1].md' && git commit -m "docs: must not stage note1 add" -m "Verified-by: ${verifiedPlain}"`,
        cwd,
      }),
    ),
    /differs from verified working tree/,
  );
});

test("pre-tool-gate allows CRLF-to-LF normalized staging via .gitattributes and rejects stale index or staged .verify", (t) => {
  const { cwd } = createFixtureRepo(t);
  pass(runCmd(cwd, "git", ["checkout", "-qb", "feat/crlf-and-verify-index"]));
  setFile(cwd, ".gitattributes", "* text=auto\n");
  pass(runCmd(cwd, "git", ["add", ".gitattributes"]));
  gitCommit(cwd, "chore: enable text=auto");

  // Write CRLF file; raw worktree fp12 differs from LF-normalized index, but projected worktree fp12 matches staged index.
  setFile(cwd, "crlf.txt", "line1\r\nline2\r\n");
  const fpCrlf = computeTreeFingerprint(cwd);
  const projectedFp = computeProjectedWorktreeFingerprint(cwd);
  assert.notEqual(projectedFp, fpCrlf);

  writeValidEvidence(cwd, {
    fp12: fpCrlf,
    scope: "non-runtime",
    triggered: ["- secrets-and-proof: pass — ok"],
    e2e: `non-runtime doc update; proof in .verify/proof/${fpCrlf}/out.txt`,
    proofFile: "out.txt",
    proofContent: "ok\n",
  });
  pass(runVerify(cwd, "stamp"));
  const { verifiedBy: verifiedCrlf } = verifyStatus(cwd);

  // Staging and committing CRLF file is ALLOWED.
  assertPreToolAllow(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: `git add -A && git commit -m "docs: crlf normalized" -m "Verified-by: ${verifiedCrlf}"`,
        cwd,
      }),
    ),
  );

  // Stage v1, edit worktree to v2, re-stamp v2 -> committing stale index without re-staging is DENIED.
  pass(runCmd(cwd, "git", ["add", "crlf.txt"]));
  setFile(cwd, "crlf.txt", "line1\r\nline3\r\n");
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
  const { verifiedBy: verifiedStale } = verifyStatus(cwd);

  assertPreToolDeny(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: `git commit -m "docs: stale crlf" -m "Verified-by: ${verifiedStale}"`,
        cwd,
      }),
    ),
    /differs from verified working tree/,
  );

  // Force-staging a .verify/ artifact in the candidate commit index must be rejected!
  pass(runCmd(cwd, "git", ["add", "crlf.txt"]));
  setFile(cwd, ".verify/receipt.txt", "local only\n");
  pass(runCmd(cwd, "git", ["add", "-f", ".verify/receipt.txt"]));

  assert.throws(
    () => computeIndexFingerprint(cwd),
    /Local verification artifact must not be staged for commit: \.verify\/receipt\.txt/,
  );
  assertPreToolDeny(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: `git commit -m "docs: staged verify" -m "Verified-by: ${verifiedStale}"`,
        cwd,
      }),
    ),
    /Local verification artifact must not be staged for commit/,
  );
});

test("runtime E2E validation rejects negated Playwright claims and unit-only proof logs", (t) => {
  const { cwd } = createFixtureRepo(t);
  pass(runCmd(cwd, "git", ["checkout", "-qb", "feat/e2e-strict"]));
  setFile(cwd, "src/index.ts", "export const ok = 99;\n");
  const fp12 = computeTreeFingerprint(cwd);
  const triggered = [
    "- probe-ratchet: pass — checked",
    "- secrets-and-proof: pass — checked",
  ];

  // Negated Playwright clause + unit tests passed -> REJECTED.
  writeValidEvidence(cwd, {
    fp12,
    scope: "runtime",
    triggered,
    e2e: `Playwright was not run; unit tests passed; proof in .verify/proof/${fp12}/e2e.log`,
    proofFile: "e2e.log",
    proofContent: "playwright: 2 passed, 0 failed\n",
  });
  fail(runVerify(cwd, "stamp"), /observed verification outcome/);

  // Bare "Ran Playwright" without explicit pass/verified outcome -> REJECTED.
  writeValidEvidence(cwd, {
    fp12,
    scope: "runtime",
    triggered,
    e2e: `Ran Playwright against Mock Edge at http://127.0.0.1:3100; proof in .verify/proof/${fp12}/e2e.log`,
    proofFile: "e2e.log",
    proofContent: "playwright: 2 passed, 0 failed\n",
  });
  fail(runVerify(cwd, "stamp"), /observed verification outcome/);

  // Runtime prose claims pass, but cited proof artifact is a unit-test-only text log -> REJECTED.
  writeValidEvidence(cwd, {
    fp12,
    scope: "runtime",
    triggered,
    e2e: `Playwright E2E passed; proof in .verify/proof/${fp12}/unit.log`,
    proofFile: "unit.log",
    proofContent: "vitest: 10 passed, 0 failed\n",
  });
  fail(runVerify(cwd, "stamp"), /runtime\/E2E execution evidence/);

  // Runtime proof log reporting non-zero failures -> REJECTED.
  writeValidEvidence(cwd, {
    fp12,
    scope: "runtime",
    triggered,
    e2e: `Playwright E2E passed; proof in .verify/proof/${fp12}/failed.log`,
    proofFile: "failed.log",
    proofContent: "playwright: 1 passed, 1 failed\n",
  });
  fail(runVerify(cwd, "stamp"), /runtime\/E2E execution evidence/);

  // Runtime proof log reporting non-zero skipped tests -> REJECTED.
  writeValidEvidence(cwd, {
    fp12,
    scope: "runtime",
    triggered,
    e2e: `Playwright E2E passed; proof in .verify/proof/${fp12}/skipped.log`,
    proofFile: "skipped.log",
    proofContent: "playwright: 3 passed, 1 skipped, 0 failed\n",
  });
  fail(runVerify(cwd, "stamp"), /runtime\/E2E execution evidence/);

  // Header-only 9-byte PNG stub -> REJECTED.
  setFile(
    cwd,
    `.verify/proof/${fp12}/stub.png`,
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
  );
  writeValidEvidence(cwd, {
    fp12,
    scope: "runtime",
    triggered,
    e2e: `Playwright E2E against Mock Edge at http://127.0.0.1:3100 passed (3 passed, 0 failed); proof in .verify/proof/${fp12}/stub.png`,
    proofFile: null,
    proofContent: null,
  });
  fail(runVerify(cwd, "stamp"), /runtime\/E2E execution evidence/);

  // Arbitrary NUL binary crash dump -> REJECTED.
  setFile(
    cwd,
    `.verify/proof/${fp12}/crash.bin`,
    Buffer.from([0x00, 0xde, 0xad, 0xbe, 0xef]),
  );
  writeValidEvidence(cwd, {
    fp12,
    scope: "runtime",
    triggered,
    e2e: `Playwright E2E against Mock Edge at http://127.0.0.1:3100 passed (3 passed, 0 failed); proof in .verify/proof/${fp12}/crash.bin`,
    proofFile: null,
    proofContent: null,
  });
  fail(runVerify(cwd, "stamp"), /runtime\/E2E execution evidence/);

  // Complete valid 1x1 PNG screenshot proof on the runtime line -> ACCEPTED.
  setFile(
    cwd,
    `.verify/proof/${fp12}/shot.png`,
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
      "base64",
    ),
  );
  writeValidEvidence(cwd, {
    fp12,
    scope: "runtime",
    triggered,
    e2e: `Playwright E2E against Mock Edge at http://127.0.0.1:3100 passed (3 passed, 0 failed); proof in .verify/proof/${fp12}/shot.png`,
    proofFile: null,
    proofContent: null,
  });
  pass(runVerify(cwd, "stamp"));
});

test("scanForSecrets detects secrets in UTF-8 files marked binary or custom diff driver in .gitattributes", (t) => {
  const { cwd } = createFixtureRepo(t);
  pass(runCmd(cwd, "git", ["checkout", "-qb", "feat/binary-diff-secret"]));
  setFile(
    cwd,
    ".gitattributes",
    "secret-bin.txt binary\nsecret-drv.txt diff=custom\n",
  );
  setFile(cwd, "secret-bin.txt", "clean\n");
  setFile(cwd, "secret-drv.txt", "clean\n");
  pass(
    runCmd(cwd, "git", [
      "add",
      ".gitattributes",
      "secret-bin.txt",
      "secret-drv.txt",
    ]),
  );
  gitCommit(cwd, "chore: add custom diff attributes");
  pass(
    runCmd(cwd, "git", ["config", "diff.custom.textconv", "printf redacted"]),
  );
  pass(runCmd(cwd, "git", ["config", "diff.custom.command", "true"]));

  const fakeGhToken = "ghp_" + "9876543210abcdefghij9876543210";
  const fakeAnthropicKey = "sk-ant-" + "api03_customdriver987654";

  // Unstaged working-tree secrets in binary + custom-driver files.
  setFile(cwd, "secret-bin.txt", `token=${fakeGhToken}\n`);
  setFile(cwd, "secret-drv.txt", `key=${fakeAnthropicKey}\n`);
  const fpUnstaged = computeTreeFingerprint(cwd);
  const unstagedFindings = scanForSecrets(cwd, "main", fpUnstaged);
  assert.ok(
    unstagedFindings.some((f) => /git diff:.*GitHub classic token/.test(f)),
    `expected binary-attr worktree secret, got: ${unstagedFindings.join("; ")}`,
  );
  assert.ok(
    unstagedFindings.some((f) => /git diff:.*Anthropic API key/.test(f)),
    `expected custom-driver worktree secret, got: ${unstagedFindings.join("; ")}`,
  );

  // Staged (--cached) secrets, then revert working tree so only index holds them.
  pass(runCmd(cwd, "git", ["add", "secret-bin.txt", "secret-drv.txt"]));
  setFile(cwd, "secret-bin.txt", "clean\n");
  setFile(cwd, "secret-drv.txt", "clean\n");
  const fpStaged = computeTreeFingerprint(cwd);
  const stagedFindings = scanForSecrets(cwd, "main", fpStaged);
  assert.ok(
    stagedFindings.some((f) =>
      /git diff --cached:.*GitHub classic token/.test(f),
    ),
    `expected binary-attr staged secret, got: ${stagedFindings.join("; ")}`,
  );
  assert.ok(
    stagedFindings.some((f) => /git diff --cached:.*Anthropic API key/.test(f)),
    `expected custom-driver staged secret, got: ${stagedFindings.join("; ")}`,
  );
});

test("stop-gate 4th-stop BLOCKED escalation survives unsafe symlink in proof dir while PASS stamp still rejects it", (t) => {
  const { cwd } = createFixtureRepo(t);
  pass(runCmd(cwd, "git", ["checkout", "-qb", "feat/symlink-blocked"]));
  setFile(cwd, "README.md", "# Symlink escalation test\n");
  const fp12 = computeTreeFingerprint(cwd);

  // Create a disallowed directory symlink/junction inside .verify/proof/<fp12>/.
  mkdirSync(join(cwd, "linked-dir"), { recursive: true });
  mkdirSync(join(cwd, `.verify/proof/${fp12}`), { recursive: true });
  setFile(cwd, `.verify/proof/${fp12}/out.txt`, "ok\n");
  symlinkSync(
    join(cwd, "linked-dir"),
    join(cwd, `.verify/proof/${fp12}/bad-link`),
    process.platform === "win32" ? "junction" : "dir",
  );

  // Attempting to mint a PASS stamp MUST still reject the symlink.
  writeValidEvidence(cwd, {
    fp12,
    scope: "non-runtime",
    triggered: ["- secrets-and-proof: pass — ok"],
    e2e: `non-runtime doc update; proof in .verify/proof/${fp12}/out.txt`,
    proofFile: null,
    proofContent: null,
  });
  fail(runVerify(cwd, "stamp"), /Symlink is not allowed under \.verify/);

  // 4th stop escalates cleanly to BLOCKED despite the rejected PASS symlink!
  const sid = "symlink-esc";
  for (let i = 1; i <= 3; i++) {
    assertStopBlock(
      "claude",
      runHook(cwd, STOP_HOOK, "claude", { session_id: sid, cwd }),
      new RegExp(`attempt ${i}/3 for fp:${fp12}`),
    );
  }
  assertStopAllow(
    "claude",
    runHook(cwd, STOP_HOOK, "claude", { session_id: sid, cwd }),
  );

  const status = verifyStatus(cwd);
  assert.equal(status.ok, true, status.reasons.join("; "));
  assert.equal(status.verdict, "BLOCKED");
  assert.equal(status.fp12, fp12);

  // Subsequent stop remains immediately allowed without re-entering the 1/3 loop.
  assertStopAllow(
    "claude",
    runHook(cwd, STOP_HOOK, "claude", { session_id: sid, cwd }),
  );

  // Manual `verify-check.mjs stamp` with VERDICT: BLOCKED also succeeds despite the symlink.
  pass(runVerify(cwd, "stamp"));
  assert.equal(verifyStatus(cwd).ok, true);
  assert.equal(verifyStatus(cwd).verdict, "BLOCKED");
});

test("pre-tool-gate handles --include staged deletions, :(glob) partial commits, and stamp-bound projectedFp12", (t) => {
  const { cwd } = createFixtureRepo(t);
  pass(runCmd(cwd, "git", ["checkout", "-qb", "feat/include-and-glob"]));
  setFile(cwd, "docs/gone.md", "# Gone v1\n");
  setFile(cwd, "docs/keep.md", "# Keep v1\n");
  pass(runCmd(cwd, "git", ["add", "docs/gone.md", "docs/keep.md"]));
  gitCommit(cwd, "docs: add gone and keep");

  // 1) `git commit --include docs` preserves staged deletion of `docs/gone.md` even if recreated untracked on disk.
  pass(runCmd(cwd, "git", ["rm", "-q", "docs/gone.md"]));
  setFile(cwd, "docs/gone.md", "# Recreated untracked\n");
  setFile(cwd, "docs/keep.md", "# Keep v2\n");
  const fpUntracked = computeTreeFingerprint(cwd);
  writeValidEvidence(cwd, {
    fp12: fpUntracked,
    scope: "non-runtime",
    triggered: ["- secrets-and-proof: pass — ok"],
    e2e: `non-runtime doc update; proof in .verify/proof/${fpUntracked}/out.txt`,
    proofFile: "out.txt",
    proofContent: "ok\n",
  });
  pass(runVerify(cwd, "stamp"));
  const statusUntracked = verifyStatus(cwd);
  assert.equal(statusUntracked.ok, true);
  assert.equal(
    statusUntracked.projectedFp12,
    computeProjectedWorktreeFingerprint(cwd, fpUntracked),
  );
  assert.throws(
    () => computeProjectedWorktreeFingerprint(cwd, "000000000000"),
    /Worktree changed/,
  );

  // Because `git commit --include docs` does NOT re-add untracked `docs/gone.md`, committed tree omits it -> DENIED!
  assertPreToolDeny(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: `git commit --include docs -m "docs: include omits recreated" -m "Verified-by: ${statusUntracked.verifiedBy}"`,
        cwd,
      }),
    ),
    /differs from verified working tree/,
  );

  // Removing the recreated untracked file aligns disk with staged deletion -> `git commit --include docs` ALLOWED!
  unlinkSync(join(cwd, "docs/gone.md"));
  const fpDeleted = computeTreeFingerprint(cwd);
  writeValidEvidence(cwd, {
    fp12: fpDeleted,
    scope: "non-runtime",
    triggered: ["- secrets-and-proof: pass — ok"],
    e2e: `non-runtime doc update; proof in .verify/proof/${fpDeleted}/out.txt`,
    proofFile: "out.txt",
    proofContent: "ok\n",
  });
  pass(runVerify(cwd, "stamp"));
  const statusDeleted = verifyStatus(cwd);
  assertPreToolAllow(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: `git commit --include docs -m "docs: include keeps deletion" -m "Verified-by: ${statusDeleted.verifiedBy}"`,
        cwd,
      }),
    ),
  );

  // 2) `git commit ... -- ':(glob)docs/*.md'` partial commit succeeds via `ls-files --with-tree=HEAD --error-unmatch` (including staged deletion!).
  assertPreToolAllow(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: `git commit -m "docs: glob partial commit" -m "Verified-by: ${statusDeleted.verifiedBy}" -- ':(glob)docs/*.md'`,
        cwd,
      }),
    ),
  );

  // Modifying a file outside `:(glob)docs/*.md` causes partial glob commit to be DENIED.
  setFile(cwd, "README.md", "# Outside glob\n");
  const fpOutside = computeTreeFingerprint(cwd);
  writeValidEvidence(cwd, {
    fp12: fpOutside,
    scope: "non-runtime",
    triggered: ["- secrets-and-proof: pass — ok"],
    e2e: `non-runtime doc update; proof in .verify/proof/${fpOutside}/out.txt`,
    proofFile: "out.txt",
    proofContent: "ok\n",
  });
  pass(runVerify(cwd, "stamp"));
  const statusOutside = verifyStatus(cwd);
  assertPreToolDeny(
    "claude",
    runHook(
      cwd,
      PRE_TOOL_HOOK,
      "claude",
      makeToolPayload("claude", {
        toolName: "Bash",
        command: `git commit -m "docs: glob misses readme" -m "Verified-by: ${statusOutside.verifiedBy}" -- ':(glob)docs/*.md'`,
        cwd,
      }),
    ),
    /differs from verified working tree/,
  );

  // 3) BLOCKED stamp stores projectedFp12: null; tampering with projectedFp12 invalidates PASS stamp.
  const stampRaw = JSON.parse(readText(cwd, ".verify/.verify-stamp.json"));
  stampRaw.projectedFp12 = "000000000000";
  setFile(
    cwd,
    ".verify/.verify-stamp.json",
    JSON.stringify(stampRaw, null, 2) + "\n",
  );
  const tampered = verifyStatus(cwd);
  assert.equal(tampered.ok, false);
  assert.match(tampered.reasons.join(" "), /digest mismatch/);

  const blocked = writeBlockedEscalation(cwd, {
    fp12: fpOutside,
    scope: "non-runtime",
    reason: "Testing null projectedFp12",
  });
  assert.equal(blocked.projectedFp12, null);
  assert.equal(verifyStatus(cwd).projectedFp12, null);
});

test("scanForSecrets catches secrets when git config color.diff=always is enabled", (t) => {
  const { cwd } = createFixtureRepo(t);
  pass(runCmd(cwd, "git", ["checkout", "-qb", "feat/color-diff-secret"]));
  pass(runCmd(cwd, "git", ["config", "color.diff", "always"]));

  const fakeGhToken = "ghp_" + "colorDiffTest1234567890abcdef";
  const fakeAnthropicKey = "sk-ant-" + "api03_colorDiffTest987654";

  // Unstaged secret with color.diff=always.
  setFile(cwd, "README.md", `# Secret\ntoken=${fakeGhToken}\n`);
  const fpUnstaged = computeTreeFingerprint(cwd);
  const unstagedFindings = scanForSecrets(cwd, "main", fpUnstaged);
  assert.ok(
    unstagedFindings.some((f) => /git diff:.*GitHub classic token/.test(f)),
    `expected unstaged color.diff secret, got: ${unstagedFindings.join("; ")}`,
  );

  // Staged (--cached) secret with color.diff=always even after cleaning working tree.
  setFile(cwd, "README.md", `# Secret\nkey=${fakeAnthropicKey}\n`);
  pass(runCmd(cwd, "git", ["add", "README.md"]));
  setFile(cwd, "README.md", "# Clean again\n");
  const fpStaged = computeTreeFingerprint(cwd);
  const stagedFindings = scanForSecrets(cwd, "main", fpStaged);
  assert.ok(
    stagedFindings.some((f) => /git diff --cached:.*Anthropic API key/.test(f)),
    `expected staged color.diff secret, got: ${stagedFindings.join("; ")}`,
  );
});

test("stop-gate preserves stopAttempts and blocks stop when BLOCKED escalation write fails", (t) => {
  const { cwd } = createFixtureRepo(t);
  pass(runCmd(cwd, "git", ["checkout", "-qb", "feat/blocked-write-fail"]));
  setFile(cwd, "README.md", "# Unverified edit\n");
  const fp12 = computeTreeFingerprint(cwd);

  // Turn .verify/evidence.md into a directory so writing BLOCKED evidence fails!
  mkdirSync(join(cwd, ".verify/evidence.md"), { recursive: true });

  const sid = "blocked-write-fail";
  for (let i = 1; i <= 3; i++) {
    assertStopBlock(
      "claude",
      runHook(cwd, STOP_HOOK, "claude", { session_id: sid, cwd }),
      new RegExp(`attempt ${i}/3 for fp:${fp12}`),
    );
  }

  // 4th stop MUST fail closed with explicit BLOCKED escalation failed error and preserve stopAttempts: 3!
  assertStopBlock(
    "claude",
    runHook(cwd, STOP_HOOK, "claude", { session_id: sid, cwd }),
    /BLOCKED escalation failed/,
  );
  const afterFail = JSON.parse(readText(cwd, `.verify/sessions/${sid}.json`));
  assert.equal(afterFail.stopAttempts, 3);
  assert.equal(verifyStatus(cwd).ok, false);

  // Once .verify/evidence.md directory is removed, the very next stop escalates cleanly to durable BLOCKED!
  rmSync(join(cwd, ".verify/evidence.md"), { recursive: true, force: true });
  assertStopAllow(
    "claude",
    runHook(cwd, STOP_HOOK, "claude", { session_id: sid, cwd }),
  );
  const afterRepair = JSON.parse(readText(cwd, `.verify/sessions/${sid}.json`));
  assert.equal(afterRepair.stopAttempts, 0);
  const repairedStatus = verifyStatus(cwd);
  assert.equal(repairedStatus.ok, true);
  assert.equal(repairedStatus.verdict, "BLOCKED");
});
