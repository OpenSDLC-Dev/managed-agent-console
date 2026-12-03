// Cross-host Stop verification gate. Node 24 built-ins + git CLI only.
import {
  appendFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as verifyCheck from "../../scripts/verify-check.mjs";

const {
  appendGateLog,
  assertSafeVerifyPath,
  classifyScope,
  computeTreeFingerprint,
  git,
  listChangedFiles,
  readGateMode,
  resolveBaseRef,
  resolveRepoRoot,
  sanitizeSessionId,
  verifyStatus,
  writeBlockedEscalation,
} = verifyCheck;

const HOSTS = new Set(["claude", "codex", "antigravity"]);

function respondAllowStop(host) {
  if (host === "antigravity") {
    console.log(JSON.stringify({ decision: "stop" }));
  }
}

function respondBlockStop(host, reason) {
  if (host === "antigravity") {
    console.log(JSON.stringify({ decision: "continue", reason }));
    return;
  }
  console.log(JSON.stringify({ decision: "block", reason }));
}

function statNoThrow(filePath) {
  return lstatSync(filePath, { throwIfNoEntry: false });
}

function writeAtomicVerify(root, relPath, content) {
  const filePath = assertSafeVerifyPath(root, relPath);
  mkdirSync(dirname(filePath), { recursive: true });
  assertSafeVerifyPath(root, relPath);
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, content, { flag: "wx" });
    renameSync(tmp, filePath);
  } finally {
    rmSync(tmp, { force: true });
  }
}

function readSessionState(root, sessionRel) {
  try {
    const sessionPath = assertSafeVerifyPath(root, sessionRel);
    const st = statNoThrow(sessionPath);
    if (!st || !st.isFile()) return null;
    const parsed = JSON.parse(readFileSync(sessionPath, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : null;
  } catch {
    return null;
  }
}

function writeSessionState(root, sessionRel, data) {
  try {
    writeAtomicVerify(root, sessionRel, JSON.stringify(data, null, 2) + "\n");
    return true;
  } catch {
    return false;
  }
}

function hasNonVerifyDirtyWorktree(root) {
  const output = git(root, [
    "status",
    "--porcelain=v1",
    "-z",
    "--no-renames",
    "--untracked-files=all",
  ]);
  const entries = output.split("\0");
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry) continue;
    const statusCode = entry.slice(0, 2);
    const relPath = entry.slice(3).replaceAll("\\", "/");
    if (statusCode.includes("R") || statusCode.includes("C")) {
      i++;
    }
    if (relPath === ".verify" || relPath.startsWith(".verify/")) continue;
    return true;
  }
  return false;
}

function hasNonEmptyNeedsHuman(root) {
  try {
    const path = assertSafeVerifyPath(root, ".verify/NEEDS-HUMAN.md");
    const st = statNoThrow(path);
    if (!st || !st.isFile()) return false;
    return readFileSync(path, "utf8").trim().length > 0;
  } catch {
    return false;
  }
}

function appendNeedsHumanDiagnostic(root, { host, sid, fp12, reasons }) {
  try {
    const nhPath = assertSafeVerifyPath(root, ".verify/NEEDS-HUMAN.md");
    mkdirSync(dirname(nhPath), { recursive: true });
    assertSafeVerifyPath(root, ".verify/NEEDS-HUMAN.md");
    const block = [
      "",
      `## Stop-Gate Escalation (${new Date().toISOString()})`,
      `- Host: ${host}`,
      `- Session: ${sid}`,
      `- Tree fingerprint: ${fp12}`,
      `- Reason: ${reasons}`,
      "- Action needed: Resolve verification failures or run `node scripts/verify-check.mjs stamp` before committing.",
      "",
    ].join("\n");
    appendFileSync(nhPath, block, "utf8");
  } catch {
    // Ignore write failures on read-only or symlinked .verify.
  }
}

function main() {
  const host = process.argv[2];
  if (!HOSTS.has(host)) {
    console.error(
      "Usage: node .harness/hooks/stop-gate.mjs <claude|codex|antigravity>",
    );
    process.exitCode = 1;
    return;
  }

  let event = {};
  try {
    const raw = readFileSync(0, "utf8");
    if (raw.trim()) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        event = parsed;
      }
    }
  } catch {
    // Proceed with empty event; fail-safe check below still applies.
  }

  const eventCwd =
    typeof event.cwd === "string" && event.cwd.trim()
      ? event.cwd
      : process.cwd();

  let root;
  try {
    root = resolveRepoRoot(eventCwd);
  } catch {
    try {
      root = resolveRepoRoot(dirname(fileURLToPath(import.meta.url)));
    } catch {
      respondAllowStop(host);
      return;
    }
  }

  const mode = readGateMode(root);
  if (mode === "off") {
    respondAllowStop(host);
    return;
  }

  if (host === "antigravity") {
    if (event.fullyIdle === false) {
      respondAllowStop(host);
      return;
    }
    if (
      typeof event.terminationReason === "string" &&
      event.terminationReason.length > 0 &&
      event.terminationReason !== "NO_TOOL_CALL"
    ) {
      respondAllowStop(host);
      return;
    }
  }

  if (event.agent_id || event.agent_type) {
    respondAllowStop(host);
    return;
  }

  const liveFp12 = computeTreeFingerprint(root);
  const rawSid = event.session_id ?? event.conversationId ?? "default";
  const safeSid = sanitizeSessionId(rawSid);
  const sessionRel = `.verify/sessions/${safeSid}.json`;
  const session = readSessionState(root, sessionRel);

  if (
    session !== null &&
    typeof session.baselineFp12 === "string" &&
    session.baselineFp12 === liveFp12
  ) {
    respondAllowStop(host);
    return;
  }

  const dirtyWorktree = hasNonVerifyDirtyWorktree(root);
  if (!dirtyWorktree) {
    let branchClean = false;
    if (!session?.baselineFp12) {
      branchClean = true;
    } else {
      try {
        const baseRef = resolveBaseRef(root);
        branchClean = listChangedFiles(root, baseRef).length === 0;
      } catch {
        branchClean = false;
      }
    }
    if (branchClean) {
      if (session !== null && session.stopAttempts !== 0) {
        writeSessionState(root, sessionRel, { ...session, stopAttempts: 0 });
      }
      respondAllowStop(host);
      return;
    }
  }

  const status = verifyStatus(root);
  const statusFp12 = status.fp12 || liveFp12;
  const verifiedPass = status.ok && status.verdict === "PASS";
  const verifiedBlocked =
    status.ok && status.verdict === "BLOCKED" && hasNonEmptyNeedsHuman(root);

  if (verifiedPass || verifiedBlocked) {
    if (session !== null && session.stopAttempts !== 0) {
      writeSessionState(root, sessionRel, { ...session, stopAttempts: 0 });
    }
    respondAllowStop(host);
    return;
  }

  const reasonSummary =
    status.reasons.length > 0
      ? status.reasons.join("; ")
      : `verdict is ${status.verdict ?? "missing"}`;

  appendGateLog(root, host, mode, "stop-gate", safeSid, reasonSummary);

  if (mode === "observe") {
    respondAllowStop(host);
    return;
  }

  const prevAttempts =
    Number.isInteger(session?.stopAttempts) && session.stopAttempts >= 0
      ? session.stopAttempts
      : 0;

  if (prevAttempts < 3) {
    const nextAttempts = prevAttempts + 1;
    const saved = writeSessionState(root, sessionRel, {
      ...(session ?? {
        sessionId: String(rawSid),
        host,
        baselineFp12: null,
        startedAt: new Date().toISOString(),
      }),
      stopAttempts: nextAttempts,
      lastAttemptAt: new Date().toISOString(),
      lastFp12: statusFp12,
    });
    if (!saved) {
      // Unwritable or symlinked .verify cannot persist attempt counter; avoid infinite loop.
      respondAllowStop(host);
      return;
    }
    respondBlockStop(
      host,
      `Verification required before stopping (attempt ${nextAttempts}/3 for fp:${statusFp12}): ${reasonSummary}. Follow .harness/skills/verify/SKILL.md and run \`node scripts/verify-check.mjs stamp\`.`,
    );
    return;
  }

  appendNeedsHumanDiagnostic(root, {
    host,
    sid: safeSid,
    fp12: statusFp12,
    reasons: reasonSummary,
  });
  let escalatedScope = "non-runtime";
  try {
    const baseRef = resolveBaseRef(root);
    escalatedScope = classifyScope(listChangedFiles(root, baseRef));
  } catch {
    escalatedScope = "non-runtime";
  }
  let blockedDurable = false;
  let blockedWriteErr = null;
  try {
    writeBlockedEscalation(root, {
      fp12: statusFp12,
      scope: escalatedScope,
      reason: reasonSummary,
    });
  } catch (error) {
    blockedWriteErr = error;
  }
  const postStatus = verifyStatus(root);
  blockedDurable =
    postStatus.ok &&
    postStatus.verdict === "BLOCKED" &&
    hasNonEmptyNeedsHuman(root);

  if (!blockedDurable) {
    const failureDetail =
      blockedWriteErr?.message ??
      (postStatus?.reasons?.length
        ? postStatus.reasons.join("; ")
        : "record not durable");
    const blockReason = `BLOCKED escalation failed for fp:${statusFp12} (${failureDetail}); repair .verify/ so NEEDS-HUMAN.md, evidence.md, and .verify-stamp.json can be persisted.`;
    appendGateLog(root, host, mode, "stop-gate", safeSid, blockReason);
    writeSessionState(root, sessionRel, {
      ...(session ?? {
        sessionId: String(rawSid),
        host,
        baselineFp12: null,
        startedAt: new Date().toISOString(),
      }),
      stopAttempts: prevAttempts,
      lastAttemptAt: new Date().toISOString(),
      lastFp12: statusFp12,
    });
    respondBlockStop(host, blockReason);
    return;
  }

  writeSessionState(root, sessionRel, {
    ...(session ?? {
      sessionId: String(rawSid),
      host,
      baselineFp12: null,
      startedAt: new Date().toISOString(),
    }),
    stopAttempts: 0,
    escalatedAt: new Date().toISOString(),
    lastFp12: statusFp12,
  });
  respondAllowStop(host);
}

main();
