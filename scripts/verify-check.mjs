// Runs before package installation. Only Git and Node 24 built-ins are required.
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const LOCKED_GATE_PATHS = [
  ".harness/verify/**",
  ".harness/hooks/**",
  ".harness/skills/verify/**",
  "scripts/verify-check.mjs",
  "scripts/harness-doctor.mjs",
  ".claude/settings.json",
  ".codex/hooks.json",
  ".agents/hooks.json",
  ".github/workflows/gate-change.yml",
  ".github/workflows/ci.yml",
];

export const RUNTIME_PATTERNS = [
  "src/**",
  "test/**",
  "public/**",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "next.config.*",
  "postcss.config.*",
  "tsconfig.json",
  "playwright*.ts",
  "vitest*.ts",
  "Dockerfile*",
  "scripts/build-image.mjs",
  "scripts/build-version.mjs",
];

export const VALID_GATE_MODES = new Set(["enforce", "observe", "off"]);

const GIT_ENV_STRIP = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_PREFIX",
];

const SECRET_PATTERNS = [
  { name: "Anthropic API key", regex: /sk-ant-[A-Za-z0-9_-]{12,}/ },
  { name: "Private key block", regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: "GitHub classic token", regex: /ghp_[A-Za-z0-9]{20,}/ },
  { name: "GitHub fine-grained token", regex: /github_pat_[A-Za-z0-9_]{20,}/ },
];

const EVIDENCE_KEYS = [
  "TREE-FINGERPRINT",
  "VERDICT",
  "CHANGE",
  "SCOPE",
  "TESTS",
  "TRIGGERED",
  "E2E",
  "NOT CHECKED",
  "VERIFIED-BY",
];

const EVIDENCE_HEADER_RE = new RegExp(
  `^(${EVIDENCE_KEYS.join("|")}):(?:[ \\t]*(.*))?$`,
);

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

export function git(cwd, args, options = {}) {
  const env = { ...process.env };
  for (const key of GIT_ENV_STRIP) delete env[key];
  if (options.env) {
    Object.assign(env, options.env);
  }
  const execOpts = {
    cwd,
    env,
    maxBuffer: options.maxBuffer ?? 64 * 1024 * 1024,
    stdio: [options.input !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
  };
  if (options.encoding !== null) {
    execOpts.encoding = options.encoding ?? "utf8";
  }
  if (options.input !== undefined) {
    execOpts.input = options.input;
  }
  return execFileSync("git", args, execOpts);
}

export function resolveRepoRoot(cwd = process.cwd()) {
  const top = git(cwd, ["rev-parse", "--show-toplevel"]).replace(/\r?\n$/, "");
  return realpathSync.native(top);
}

function statNoThrow(filePath) {
  return lstatSync(filePath, { throwIfNoEntry: false });
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
}

function lexCompare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function canonicalJson(value) {
  if (Array.isArray(value)) {
    return "[" + value.map(canonicalJson).join(",") + "]";
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort(lexCompare);
    return (
      "{" +
      keys
        .map((k) => JSON.stringify(k) + ":" + canonicalJson(value[k]))
        .join(",") +
      "}"
    );
  }
  return JSON.stringify(value);
}

export function matchGlob(filePath, pattern) {
  const normalized = filePath.replaceAll("\\", "/");
  if (!normalized) return false;
  if (pattern === "*" || pattern === "**") return true;
  if (pattern.endsWith("/**")) {
    const prefix = pattern.slice(0, -2);
    if (!/[*?[\]{}]/.test(prefix)) return normalized.startsWith(prefix);
  }
  return posix.matchesGlob(normalized, pattern);
}

function isVerifyPath(posixPath) {
  return posixPath === ".verify" || posixPath.startsWith(".verify/");
}

function toFsPath(root, posixPath) {
  return join(root, ...posixPath.split("/"));
}

export function assertSafeVerifyPath(root, relPath) {
  const normalized = relPath.replaceAll("\\", "/");
  const segments = normalized.split("/");
  if (
    segments[0] !== ".verify" ||
    segments.some((s) => !s || s === "." || s === "..")
  ) {
    throw new Error(`Invalid .verify path: ${relPath}`);
  }
  let current = root;
  for (const segment of segments) {
    current = join(current, segment);
    const st = statNoThrow(current);
    if (st?.isSymbolicLink()) {
      throw new Error(`Symlink is not allowed under .verify: ${relPath}`);
    }
  }
  return current;
}

function readIndexModes(root) {
  const modes = new Map();
  const raw = git(root, ["ls-files", "--stage", "-z"]);
  for (const row of raw.split("\0")) {
    if (!row) continue;
    const tab = row.indexOf("\t");
    if (tab === -1) continue;
    const [mode, , stage] = row.slice(0, tab).split(" ");
    const rel = row.slice(tab + 1).replaceAll("\\", "/");
    if (isVerifyPath(rel)) continue;
    if (stage === "0" || !modes.has(rel)) {
      modes.set(rel, mode);
    }
  }
  return modes;
}

export function computeTreeFingerprint(root) {
  const raw = git(root, [
    "ls-files",
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
  ]);
  const seen = new Set();
  for (const entry of raw.split("\0")) {
    if (!entry) continue;
    const normalized = entry.replaceAll("\\", "/");
    if (isVerifyPath(normalized)) continue;
    seen.add(normalized);
  }
  const indexModes = process.platform === "win32" ? readIndexModes(root) : null;
  const paths = [...seen].sort(lexCompare);
  const overall = createHash("sha256");
  for (const posixPath of paths) {
    const fullPath = toFsPath(root, posixPath);
    const st = statNoThrow(fullPath);
    if (!st || (!st.isFile() && !st.isSymbolicLink())) continue;
    let mode;
    let bytes;
    if (st.isSymbolicLink()) {
      mode = "120000";
      bytes = Buffer.from(readlinkSync(fullPath), "utf8");
    } else {
      const isExec =
        process.platform === "win32"
          ? indexModes.get(posixPath) === "100755"
          : Boolean(st.mode & 0o111);
      mode = isExec ? "100755" : "100644";
      bytes = readFileSync(fullPath);
    }
    const fileDigest = sha256Hex(bytes);
    overall.update(mode + "\0" + posixPath + "\0" + fileDigest + "\n");
  }
  return overall.digest("hex").slice(0, 12);
}

export function computeIndexFingerprint(root, indexFile, extraEnv) {
  const env = { ...(extraEnv ?? {}) };
  if (indexFile) {
    env.GIT_INDEX_FILE = indexFile;
  }
  const raw = git(root, ["ls-files", "--stage", "-z"], { env });
  const entries = [];
  for (const row of raw.split("\0")) {
    if (!row) continue;
    const tab = row.indexOf("\t");
    if (tab === -1) continue;
    const [mode, oid, stage] = row.slice(0, tab).split(" ");
    const rel = row.slice(tab + 1).replaceAll("\\", "/");
    if (isVerifyPath(rel)) {
      throw new Error(
        `Local verification artifact must not be staged for commit: ${rel}`,
      );
    }
    if (stage !== "0") {
      throw new Error(`Unresolved merge conflict in Git index: ${rel}`);
    }
    if (mode !== "100644" && mode !== "100755" && mode !== "120000") continue;
    entries.push({ mode, oid, rel });
  }
  entries.sort((a, b) => lexCompare(a.rel, b.rel));

  const overall = createHash("sha256");
  if (entries.length === 0) {
    return overall.digest("hex").slice(0, 12);
  }

  const uniqueOids = [...new Set(entries.map((e) => e.oid))];
  const batchBuf = git(root, ["cat-file", "--batch"], {
    env,
    encoding: null,
    input: uniqueOids.join("\n") + "\n",
    maxBuffer: 256 * 1024 * 1024,
  });
  const blobDigests = new Map();
  let offset = 0;
  for (const oid of uniqueOids) {
    const nl = batchBuf.indexOf(0x0a, offset);
    if (nl === -1) {
      throw new Error("Unexpected EOF reading Git blobs via cat-file --batch.");
    }
    const header = batchBuf.subarray(offset, nl).toString("utf8");
    offset = nl + 1;
    const parts = header.split(" ");
    if (parts.length < 3 || parts[1] === "missing") {
      throw new Error(`Missing Git object in index: ${oid}`);
    }
    const size = Number(parts[2]);
    if (
      !Number.isInteger(size) ||
      size < 0 ||
      offset + size > batchBuf.length
    ) {
      throw new Error(`Invalid Git blob size in cat-file --batch: ${header}`);
    }
    const content = batchBuf.subarray(offset, offset + size);
    offset += size + 1;
    blobDigests.set(oid, sha256Hex(content));
  }

  for (const { mode, oid, rel } of entries) {
    overall.update(mode + "\0" + rel + "\0" + blobDigests.get(oid) + "\n");
  }
  return overall.digest("hex").slice(0, 12);
}

export function computeProjectedWorktreeFingerprint(root, expectedRawFp12) {
  if (expectedRawFp12 !== undefined && expectedRawFp12 !== null) {
    const beforeFp12 = computeTreeFingerprint(root);
    if (beforeFp12 !== expectedRawFp12) {
      throw new Error(
        `Worktree changed before computing projected fingerprint (expected ${expectedRawFp12}, got ${beforeFp12}).`,
      );
    }
  }
  const tmpDir = mkdtempSync(join(tmpdir(), "console-verify-wt-"));
  try {
    const indexPathRaw = git(root, [
      "rev-parse",
      "--git-path",
      "index",
    ]).replace(/\r?\n$/, "");
    const realIndexPath = resolve(root, indexPathRaw);
    const objectsPathRaw = git(root, [
      "rev-parse",
      "--git-path",
      "objects",
    ]).replace(/\r?\n$/, "");
    const realObjectsPath = resolve(root, objectsPathRaw);

    const wtTmpIndex = join(tmpDir, "index");
    const wtTmpObjects = join(tmpDir, "objects");
    mkdirSync(wtTmpObjects, { recursive: true });

    const realIndexStat = statNoThrow(realIndexPath);
    if (realIndexStat?.isFile()) {
      copyFileSync(realIndexPath, wtTmpIndex);
      utimesSync(wtTmpIndex, realIndexStat.atime, realIndexStat.mtime);
    }

    const wtShadowEnv = {
      GIT_INDEX_FILE: wtTmpIndex,
      GIT_OBJECT_DIRECTORY: wtTmpObjects,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: realObjectsPath,
    };

    git(root, ["--literal-pathspecs", "add", "-A", "--", "."], {
      env: wtShadowEnv,
    });
    git(
      root,
      ["rm", "--cached", "-r", "--ignore-unmatch", "--quiet", "--", ".verify"],
      { env: wtShadowEnv },
    );

    const projectedFp12 = computeIndexFingerprint(
      root,
      wtTmpIndex,
      wtShadowEnv,
    );
    if (expectedRawFp12 !== undefined && expectedRawFp12 !== null) {
      const afterFp12 = computeTreeFingerprint(root);
      if (afterFp12 !== expectedRawFp12) {
        throw new Error(
          `Worktree changed while computing projected fingerprint (expected ${expectedRawFp12}, got ${afterFp12}).`,
        );
      }
    }
    return projectedFp12;
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

function hasCommit(root, ref) {
  try {
    git(root, ["rev-parse", "--verify", "--quiet", ref + "^{commit}"]);
    return true;
  } catch {
    return false;
  }
}

export function resolveBaseRef(root, requestedBase) {
  if (requestedBase) {
    if (!hasCommit(root, requestedBase)) {
      throw new Error(
        `Base ref does not resolve to a commit: ${requestedBase}`,
      );
    }
    return requestedBase;
  }
  for (const candidate of ["origin/main", "main", "HEAD"]) {
    if (hasCommit(root, candidate)) return candidate;
  }
  return null;
}

export function resolveDiffBase(root, baseRef) {
  if (!baseRef) return null;
  if (!hasCommit(root, "HEAD")) return baseRef;
  try {
    const mb = git(root, ["merge-base", baseRef, "HEAD"]).trim();
    return mb || baseRef;
  } catch {
    return baseRef;
  }
}

export function listChangedFiles(root, baseRef) {
  const diffBase = resolveDiffBase(root, baseRef);
  const changed = new Set();
  const addFromNul = (output) => {
    for (const entry of output.split("\0")) {
      if (!entry) continue;
      const normalized = entry.replaceAll("\\", "/");
      if (isVerifyPath(normalized)) continue;
      changed.add(normalized);
    }
  };

  if (diffBase) {
    addFromNul(
      git(root, ["diff", "-z", "--no-renames", "--name-only", diffBase]),
    );
  }
  if (hasCommit(root, "HEAD")) {
    addFromNul(
      git(root, ["diff", "-z", "--no-renames", "--name-only", "--cached"]),
    );
  } else {
    addFromNul(git(root, ["ls-files", "-z", "--cached"]));
  }
  addFromNul(git(root, ["diff", "-z", "--no-renames", "--name-only"]));
  addFromNul(git(root, ["ls-files", "-z", "--others", "--exclude-standard"]));

  return [...changed].sort(lexCompare);
}

export function findLockedGateFiles(changedFiles) {
  return changedFiles.filter((file) =>
    LOCKED_GATE_PATHS.some((pattern) => matchGlob(file, pattern)),
  );
}

export function classifyScope(changedFiles) {
  return changedFiles.some((file) =>
    RUNTIME_PATTERNS.some((pattern) => matchGlob(file, pattern)),
  )
    ? "runtime"
    : "non-runtime";
}

function parseChecksJson(text, sourceLabel) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${sourceLabel} contains invalid JSON.`);
  }
  if (!isPlainObject(parsed) || !Array.isArray(parsed.checks)) {
    throw new Error(`${sourceLabel} must declare a "checks" array.`);
  }
  const seenIds = new Set();
  const checks = [];
  for (const item of parsed.checks) {
    if (
      !isPlainObject(item) ||
      typeof item.id !== "string" ||
      !/^[a-z0-9][a-z0-9-]*$/.test(item.id) ||
      !Array.isArray(item.when) ||
      item.when.length === 0 ||
      !item.when.every((g) => typeof g === "string" && g.length > 0) ||
      typeof item.check !== "string" ||
      !item.check.trim() ||
      typeof item.why !== "string" ||
      !item.why.trim()
    ) {
      throw new Error(`${sourceLabel} contains a malformed check entry.`);
    }
    if (seenIds.has(item.id)) {
      throw new Error(`${sourceLabel} declares duplicate check id: ${item.id}`);
    }
    seenIds.add(item.id);
    checks.push(item);
  }
  return checks;
}

function readBaselineChecks(root, baseRef) {
  const diffBase = resolveDiffBase(root, baseRef);
  if (!diffBase) return null;
  try {
    const raw = git(root, ["show", `${diffBase}:.harness/verify/checks.json`]);
    return parseChecksJson(raw, `${diffBase}:.harness/verify/checks.json`);
  } catch {
    return null;
  }
}

function readWorkingChecks(root) {
  const path = toFsPath(root, ".harness/verify/checks.json");
  const st = statNoThrow(path);
  if (!st || !st.isFile()) return null;
  return parseChecksJson(
    readFileSync(path, "utf8"),
    ".harness/verify/checks.json",
  );
}

export function loadEffectiveChecks(root, baseRef, allowGateChange = false) {
  const baseline = readBaselineChecks(root, baseRef);
  const working = readWorkingChecks(root);
  if (!baseline && !working) {
    throw new Error(".harness/verify/checks.json is missing.");
  }
  if (allowGateChange) {
    return working ?? baseline;
  }
  if (!baseline) {
    return working;
  }
  if (!working) {
    return baseline;
  }
  const byId = new Map();
  for (const check of baseline) {
    byId.set(check.id, check);
  }
  for (const check of working) {
    if (!byId.has(check.id)) {
      byId.set(check.id, check);
    }
  }
  return [...byId.values()];
}

export function computeTriggeredChecks(checks, changedFiles) {
  return checks.filter((check) =>
    changedFiles.some((file) =>
      check.when.some((pattern) => matchGlob(file, pattern)),
    ),
  );
}

export function parseEvidence(text) {
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  const sections = {};
  let currentKey = null;

  for (const line of lines) {
    const match = EVIDENCE_HEADER_RE.exec(line);
    if (match) {
      const key = match[1];
      if (Object.hasOwn(sections, key)) {
        throw new Error(`Duplicate section in .verify/evidence.md: ${key}`);
      }
      currentKey = key;
      const inline = (match[2] ?? "").trim();
      sections[key] = inline ? [inline] : [];
    } else if (currentKey !== null) {
      sections[currentKey].push(line);
    }
  }

  const result = {};
  for (const key of EVIDENCE_KEYS) {
    if (Object.hasOwn(sections, key)) {
      result[key] = sections[key].join("\n").trim();
    }
  }
  return result;
}

function validateTestsSummary(testsText, reasons) {
  if (!testsText) {
    reasons.push("TESTS section is missing or empty.");
    return;
  }
  const failedCounts = [];
  for (const m of testsText.matchAll(
    /\b(\d+)\s+failed\b|\bfailed\s*[=:]\s*(\d+)\b/gi,
  )) {
    failedCounts.push(Number(m[1] ?? m[2]));
  }
  const skippedCounts = [];
  for (const m of testsText.matchAll(
    /\b(\d+)\s+skipped\b|\bskipped\s*[=:]\s*(\d+)\b/gi,
  )) {
    skippedCounts.push(Number(m[1] ?? m[2]));
  }
  if (failedCounts.length === 0) {
    reasons.push(
      "TESTS must explicitly report zero failed tests (e.g. `0 failed` or `failed=0`).",
    );
  } else if (failedCounts.some((n) => n !== 0)) {
    reasons.push("TESTS reports non-zero failed tests.");
  }
  if (skippedCounts.length === 0) {
    reasons.push(
      "TESTS must explicitly report zero skipped tests (e.g. `0 skipped` or `skipped=0`).",
    );
  } else if (skippedCounts.some((n) => n !== 0)) {
    reasons.push("TESTS reports non-zero skipped tests (skipped = failed).");
  }
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function validateTriggeredSection(triggeredText, triggeredChecks, reasons) {
  if (triggeredChecks.length === 0) return;
  if (!triggeredText) {
    reasons.push(
      `TRIGGERED section is empty; missing checks: ${triggeredChecks.map((c) => c.id).join(", ")}.`,
    );
    return;
  }
  const lines = triggeredText.split("\n");
  for (const check of triggeredChecks) {
    const re = new RegExp(
      `^\\s*(?:[-*]\\s+)?${escapeRegExp(check.id)}\\s*:\\s*pass\\b(.*)$`,
      "i",
    );
    const matchingLine = lines.find((line) => re.test(line));
    if (!matchingLine) {
      reasons.push(
        `TRIGGERED is missing a \`- ${check.id}: pass <proof>\` line.`,
      );
      continue;
    }
    const tail = re
      .exec(matchingLine)[1]
      .replace(/^[\s—–:-]+/, "")
      .trim();
    if (!tail) {
      reasons.push(
        `TRIGGERED entry for \`${check.id}\` must include non-empty proof text.`,
      );
    }
  }
}

function validateSafeRelativeProofPath(relPath, fp12) {
  const normalized = relPath.replaceAll("\\", "/");
  const expectedPrefix = `.verify/proof/${fp12}/`;
  if (!normalized.startsWith(expectedPrefix)) return null;
  const segments = normalized.split("/");
  if (segments.some((seg) => !seg || seg === "." || seg === "..")) return null;
  return normalized;
}

function extractProofReferences(text) {
  const refs = [];
  for (const match of text.matchAll(
    /\.verify[/\\]proof[/\\]([0-9a-f]{12})[/\\]([^\s,;)\]`"'<>]+)/g,
  )) {
    const fp = match[1];
    const rawRel = `.verify/proof/${fp}/${match[2].replaceAll("\\", "/")}`;
    refs.push({ fp, rawRel });
  }
  return refs;
}

const PROOF_PATH_RE =
  /\.verify[/\\]proof[/\\][0-9a-f]{12}[/\\][^\s,;)\]`"'<>]+/gi;

const RUNTIME_TARGET_RE =
  /\b(?:playwright|browser|127\.0\.0\.1(?::3100)?|localhost|mock[- ]edge|real[- ]app|http|spec\.ts)\b|https?:\/\//i;

const RUNTIME_NEGATION_RE =
  /\b(?:not\s+run|was\s+not|were\s+not|did\s+not|didn't|wasn't|never|skip(?:ped|ping|s)?|omit(?:ted|ting|s)?|defer(?:red|ring|s)?|pending|untested|without|failed)\b|\bn\/a\b/i;

const RUNTIME_OUTCOME_RE =
  /\b(?:pass(?:ed)?|verif(?:ied|y)|status\s+2\d\d|\d+\s+passed|succeeded)\b/i;

const RUNTIME_PROOF_TEXT_RE =
  /\b(?:playwright|chromium|firefox|webkit|browser|127\.0\.0\.1(?::\d+)?|localhost(?::\d+)?|mock[- ]edge|status|200)\b|http\/|https?:\/\/|\.spec\.ts\b/i;

function resolveValidProofFile(root, rawRel, fp12) {
  const candidates = [rawRel, rawRel.replace(/[.:!?]+$/, "")];
  for (const candidate of candidates) {
    const safeRel = validateSafeRelativeProofPath(candidate, fp12);
    if (!safeRel) continue;
    let fullPath;
    try {
      fullPath = assertSafeVerifyPath(root, safeRel);
    } catch {
      continue;
    }
    const st = statNoThrow(fullPath);
    if (st && st.isFile() && st.size > 0) {
      return safeRel;
    }
  }
  return null;
}

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);
const PNG_IEND_CHUNK = Buffer.from([
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);
const ZIP_EOCD_SIGNATURE = Buffer.from([0x50, 0x4b, 0x05, 0x06]);

function isValidBinaryCapture(bytes) {
  // PNG: signature + valid IHDR + trailing IEND chunk.
  if (
    bytes.length >= 57 &&
    bytes.subarray(0, 8).equals(PNG_SIGNATURE) &&
    bytes.readUInt32BE(8) === 13 &&
    bytes.toString("ascii", 12, 16) === "IHDR" &&
    bytes.readUInt32BE(16) > 0 &&
    bytes.readUInt32BE(20) > 0 &&
    bytes.subarray(bytes.length - 12).equals(PNG_IEND_CHUNK)
  ) {
    return true;
  }

  // JPEG: SOI + marker prefix + SOF/SOS marker in body + EOI.
  if (
    bytes.length >= 20 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff &&
    bytes[bytes.length - 2] === 0xff &&
    bytes[bytes.length - 1] === 0xd9
  ) {
    const body = bytes.subarray(3, bytes.length - 2);
    for (let i = 0; i < body.length - 1; i++) {
      if (
        body[i] === 0xff &&
        (body[i + 1] === 0xc0 ||
          body[i + 1] === 0xc1 ||
          body[i + 1] === 0xc2 ||
          body[i + 1] === 0xda)
      ) {
        return true;
      }
    }
  }

  // WebP: RIFF header with matching file size + WEBP + VP8/VP8L/VP8X chunk.
  if (
    bytes.length >= 20 &&
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.readUInt32LE(4) + 8 === bytes.length &&
    bytes.toString("ascii", 8, 12) === "WEBP"
  ) {
    const chunk = bytes.toString("ascii", 12, 16);
    if (chunk === "VP8 " || chunk === "VP8L" || chunk === "VP8X") {
      return true;
    }
  }

  // ZIP: local file header + End of Central Directory record near tail.
  if (
    bytes.length >= 30 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  ) {
    const tailLen = Math.min(bytes.length, 65557);
    if (bytes.subarray(bytes.length - tailLen).includes(ZIP_EOCD_SIGNATURE)) {
      return true;
    }
  }

  return false;
}

function isValidRuntimeProofArtifact(root, relPath) {
  let bytes;
  try {
    bytes = readFileSync(assertSafeVerifyPath(root, relPath));
  } catch {
    return false;
  }
  if (bytes.length === 0) return false;
  if (isValidBinaryCapture(bytes)) return true;
  const text = decodeUtf8IfText(bytes);
  if (text === null) return false;
  if (
    /\b[1-9]\d*\s+(?:failed|skipped)\b/i.test(text) ||
    /\b(?:failed|skipped)\s*[:=]\s*[1-9]\d*\b/i.test(text)
  ) {
    return false;
  }
  return RUNTIME_PROOF_TEXT_RE.test(text);
}

function validateE2eSection(
  root,
  e2eText,
  declaredScope,
  actualScope,
  fp12,
  reasons,
) {
  if (!e2eText) {
    reasons.push("E2E section is missing or empty.");
    return;
  }
  const refs = extractProofReferences(e2eText);
  const validFiles = [];
  for (const { fp, rawRel } of refs) {
    if (fp !== fp12) {
      reasons.push(
        `E2E references proof for stale fingerprint ${fp} (expected ${fp12}).`,
      );
      continue;
    }
    const resolvedRel = resolveValidProofFile(root, rawRel, fp12);
    if (resolvedRel) {
      validFiles.push(resolvedRel);
    } else {
      reasons.push(`E2E references missing or empty proof artifact: ${rawRel}`);
    }
  }

  if (validFiles.length === 0) {
    reasons.push(
      `E2E must reference at least one existing non-empty artifact file under .verify/proof/${fp12}/.`,
    );
  }

  const effectiveScope = actualScope === "runtime" ? "runtime" : declaredScope;
  if (effectiveScope === "runtime") {
    const proseWithoutProofPaths = e2eText.replace(PROOF_PATH_RE, " ");
    const hasAnyRuntimeKeyword = RUNTIME_TARGET_RE.test(proseWithoutProofPaths);
    let hasValidRuntimeClause = false;
    let hasValidRuntimeLineWithProof = false;
    let hasValidRuntimeProofOnRuntimeLine = false;

    for (const rawLine of e2eText.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const lineProse = line.replace(PROOF_PATH_RE, " ");
      const clauses = lineProse.split(";");
      const lineHasValidClause = clauses.some((clause) => {
        if (!RUNTIME_TARGET_RE.test(clause)) return false;
        const clauseForNegation = clause
          .replace(/\b0\s+(?:failed|skipped)\b/gi, " ")
          .replace(/\b(?:failed|skipped)\s*=\s*0\b/gi, " ");
        if (RUNTIME_NEGATION_RE.test(clauseForNegation)) return false;
        return RUNTIME_OUTCOME_RE.test(clause);
      });
      if (!lineHasValidClause) continue;

      hasValidRuntimeClause = true;
      const lineValidFiles = [];
      for (const { fp, rawRel } of extractProofReferences(line)) {
        if (fp !== fp12) continue;
        const resolvedRel = resolveValidProofFile(root, rawRel, fp12);
        if (resolvedRel) lineValidFiles.push(resolvedRel);
      }
      if (lineValidFiles.length > 0) {
        hasValidRuntimeLineWithProof = true;
        if (
          lineValidFiles.some((rel) => isValidRuntimeProofArtifact(root, rel))
        ) {
          hasValidRuntimeProofOnRuntimeLine = true;
          break;
        }
      }
    }

    if (!hasAnyRuntimeKeyword) {
      reasons.push(
        "E2E for runtime changes must describe real-app or Playwright verification outside proof file paths.",
      );
    } else if (!hasValidRuntimeClause) {
      reasons.push(
        "E2E for runtime changes must record an observed verification outcome (e.g. passed, verified, status 200, succeeded) in the same non-negated clause as the real-app or Playwright verification outside proof file paths.",
      );
    } else if (!hasValidRuntimeLineWithProof) {
      reasons.push(
        `E2E for runtime changes must cite an existing non-empty proof file under .verify/proof/${fp12}/ on the same line item as the real-app or Playwright verification outcome.`,
      );
    } else if (!hasValidRuntimeProofOnRuntimeLine) {
      reasons.push(
        "E2E proof artifact cited for runtime verification must be a valid binary capture/archive or text log containing runtime/E2E execution evidence with 0 failures and 0 skipped tests.",
      );
    }
  } else if (!/\bnon-runtime\b/i.test(e2eText)) {
    reasons.push(
      "E2E for non-runtime changes must explicitly state `non-runtime`.",
    );
  }
}

function parseVerifiedBy(rawValue, fp12, requireGateChange, reasons) {
  if (!rawValue) {
    reasons.push("VERIFIED-BY section is missing or empty.");
    return null;
  }
  const stripped = rawValue.replace(/^Verified-by:\s*/i, "").trim();
  const match = /^(.+?)\s*\(fp:([0-9a-f]{12})\)$/.exec(stripped);
  if (!match) {
    reasons.push(`VERIFIED-BY must have format \`<tokens> (fp:${fp12})\`.`);
    return null;
  }
  const rawTokens = match[1].trim();
  const fp = match[2];
  if (fp !== fp12) {
    reasons.push(
      `VERIFIED-BY fingerprint ${fp} does not match live tree fingerprint ${fp12}.`,
    );
    return null;
  }
  const tokens = rawTokens
    .split(/[,\s]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (
    tokens.length === 0 ||
    !tokens.every((t) => /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(t))
  ) {
    reasons.push("VERIFIED-BY must contain valid verification tokens.");
    return null;
  }
  if (requireGateChange && !tokens.includes("gate-change")) {
    reasons.push(
      "VERIFIED-BY must include the `gate-change` token when locked gate files changed.",
    );
    return null;
  }
  return `${rawTokens} (fp:${fp12})`;
}

function walkProofFiles(root, dirRel, out) {
  const fullDir = assertSafeVerifyPath(root, dirRel);
  const st = statNoThrow(fullDir);
  if (!st || !st.isDirectory()) return;
  for (const name of readdirSync(fullDir).sort(lexCompare)) {
    const childRel = `${dirRel}/${name}`;
    const childPath = assertSafeVerifyPath(root, childRel);
    const childStat = statNoThrow(childPath);
    if (!childStat) continue;
    if (childStat.isDirectory()) {
      walkProofFiles(root, childRel, out);
    } else if (childStat.isFile()) {
      out.push(childRel);
    }
  }
}

export function collectProofHashes(root, fp12) {
  const dirRel = `.verify/proof/${fp12}`;
  const files = [];
  walkProofFiles(root, dirRel, files);
  const hashes = {};
  for (const relPath of files.sort(lexCompare)) {
    hashes[relPath] = sha256Hex(
      readFileSync(assertSafeVerifyPath(root, relPath)),
    );
  }
  return hashes;
}

function decodeUtf8IfText(bytes) {
  if (bytes.includes(0)) return null;
  try {
    return utf8Decoder.decode(bytes);
  } catch {
    return null;
  }
}

function scanTextForSecrets(text, sourceLabel, findings) {
  for (const { name, regex } of SECRET_PATTERNS) {
    if (regex.test(text)) {
      findings.push(`${sourceLabel}: detected ${name}`);
    }
  }
}

function extractAddedDiffLines(diffText) {
  const added = [];
  let inHunk = false;
  for (const line of diffText.replaceAll("\r\n", "\n").split("\n")) {
    if (line.startsWith("diff --git ")) {
      inHunk = false;
      continue;
    }
    if (line.startsWith("@@ ")) {
      inHunk = true;
      continue;
    }
    if (inHunk && line.startsWith("+")) {
      added.push(line.slice(1));
    }
  }
  return added.join("\n");
}

export function scanForSecrets(
  root,
  baseRef,
  fp12,
  { includeProof = true } = {},
) {
  const findings = [];
  const diffBase = resolveDiffBase(root, baseRef);
  const hasHead = hasCommit(root, "HEAD");
  const diffSpecs = diffBase
    ? [
        {
          label: "git diff",
          args: [
            "diff",
            "--no-color",
            "-a",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--unified=0",
            diffBase,
          ],
          required: true,
        },
        {
          label: "git diff --cached",
          args: [
            "diff",
            "--no-color",
            "--cached",
            "-a",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--unified=0",
            diffBase,
          ],
          required: true,
        },
      ]
    : [
        {
          label: "git diff --cached",
          args: [
            "diff",
            "--no-color",
            "--cached",
            "-a",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--unified=0",
          ],
          required: hasHead,
        },
        {
          label: "git diff",
          args: [
            "diff",
            "--no-color",
            "-a",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--unified=0",
          ],
          required: false,
        },
      ];

  for (const { label, args, required } of diffSpecs) {
    let diffText = "";
    try {
      diffText = git(root, args);
    } catch {
      if (required) {
        findings.push(`${label} failed during secret scan`);
      }
      diffText = "";
    }
    if (diffText) {
      const addedLines = extractAddedDiffLines(diffText);
      scanTextForSecrets(addedLines, label, findings);
    }
  }

  const untrackedRaw = git(root, [
    "ls-files",
    "-z",
    "--others",
    "--exclude-standard",
  ]);
  for (const entry of untrackedRaw.split("\0")) {
    if (!entry) continue;
    const rel = entry.replaceAll("\\", "/");
    if (isVerifyPath(rel)) continue;
    const fullPath = toFsPath(root, rel);
    const st = statNoThrow(fullPath);
    if (!st || !st.isFile()) continue;
    const text = decodeUtf8IfText(readFileSync(fullPath));
    if (text !== null) {
      scanTextForSecrets(text, rel, findings);
    }
  }

  if (includeProof) {
    const proofFiles = [];
    walkProofFiles(root, `.verify/proof/${fp12}`, proofFiles);
    for (const rel of proofFiles) {
      const fullPath = assertSafeVerifyPath(root, rel);
      const st = statNoThrow(fullPath);
      if (!st || !st.isFile()) continue;
      const text = decodeUtf8IfText(readFileSync(fullPath));
      if (text !== null) {
        scanTextForSecrets(text, rel, findings);
      }
    }
  }

  return findings;
}

function computeStampDigest(payload) {
  return sha256Hex(
    canonicalJson({
      version: payload.version,
      fp12: payload.fp12,
      projectedFp12: payload.projectedFp12 ?? null,
      verdict: payload.verdict,
      scope: payload.scope,
      verifiedBy: payload.verifiedBy,
      gateChange: payload.gateChange,
      triggeredIds: payload.triggeredIds,
      evidenceSha256: payload.evidenceSha256,
      proofHashes: payload.proofHashes,
    }),
  );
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

export function readGateMode(root) {
  const path = toFsPath(root, ".harness/verify/gate.json");
  const st = statNoThrow(path);
  if (!st || !st.isFile()) return "enforce";
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    if (isPlainObject(parsed) && VALID_GATE_MODES.has(parsed.mode)) {
      return parsed.mode;
    }
  } catch {
    // Malformed gate.json fails closed to enforce.
  }
  return "enforce";
}

export function sanitizeSessionId(sid) {
  const cleaned = String(sid ?? "")
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .slice(0, 128);
  return cleaned || "default";
}

export function appendGateLog(root, host, mode, hookName, sid, reasons) {
  try {
    const logPath = assertSafeVerifyPath(root, ".verify/gate.log");
    mkdirSync(dirname(logPath), { recursive: true });
    assertSafeVerifyPath(root, ".verify/gate.log");
    const line = `${new Date().toISOString()} ${host} ${mode} ${hookName} ${sanitizeSessionId(sid)}: ${reasons}\n`;
    appendFileSync(logPath, line, "utf8");
  } catch {
    // Read-only or symlinked .verify must not crash hooks.
  }
}

export function verifyStatus(root) {
  const fp12 = computeTreeFingerprint(root);
  const reasons = [];
  let stampPath;
  try {
    stampPath = assertSafeVerifyPath(root, ".verify/.verify-stamp.json");
  } catch (error) {
    return {
      ok: false,
      fp12,
      projectedFp12: null,
      verdict: null,
      scope: null,
      verifiedBy: null,
      gateChange: false,
      reasons: [error.message],
    };
  }
  const stampStat = statNoThrow(stampPath);
  if (!stampStat || !stampStat.isFile()) {
    return {
      ok: false,
      fp12,
      projectedFp12: null,
      verdict: null,
      scope: null,
      verifiedBy: null,
      gateChange: false,
      reasons: [".verify/.verify-stamp.json is missing."],
    };
  }

  let stamp;
  try {
    stamp = JSON.parse(readFileSync(stampPath, "utf8"));
  } catch {
    return {
      ok: false,
      fp12,
      projectedFp12: null,
      verdict: null,
      scope: null,
      verifiedBy: null,
      gateChange: false,
      reasons: [".verify/.verify-stamp.json contains invalid JSON."],
    };
  }

  if (!isPlainObject(stamp) || stamp.version !== 1) {
    return {
      ok: false,
      fp12,
      projectedFp12: null,
      verdict: null,
      scope: null,
      verifiedBy: null,
      gateChange: false,
      reasons: [".verify/.verify-stamp.json has unsupported version or shape."],
    };
  }

  const validProjectedFp12 =
    stamp.verdict === "PASS"
      ? typeof stamp.projectedFp12 === "string" &&
        /^[0-9a-f]{12}$/.test(stamp.projectedFp12)
      : stamp.projectedFp12 === null;

  if (
    typeof stamp.fp12 !== "string" ||
    (stamp.verdict !== "PASS" && stamp.verdict !== "BLOCKED") ||
    !validProjectedFp12 ||
    (stamp.scope !== "runtime" && stamp.scope !== "non-runtime") ||
    typeof stamp.verifiedBy !== "string" ||
    typeof stamp.gateChange !== "boolean" ||
    !Array.isArray(stamp.triggeredIds) ||
    !stamp.triggeredIds.every((id) => typeof id === "string") ||
    typeof stamp.evidenceSha256 !== "string" ||
    !isPlainObject(stamp.proofHashes) ||
    typeof stamp.digest !== "string"
  ) {
    return {
      ok: false,
      fp12,
      projectedFp12: stamp.projectedFp12 ?? null,
      verdict: stamp.verdict ?? null,
      scope: stamp.scope ?? null,
      verifiedBy: stamp.verifiedBy ?? null,
      gateChange: Boolean(stamp.gateChange),
      triggeredIds: Array.isArray(stamp.triggeredIds) ? stamp.triggeredIds : [],
      reasons: [".verify/.verify-stamp.json is missing required fields."],
    };
  }

  const expectedDigest = computeStampDigest(stamp);
  if (stamp.digest !== expectedDigest) {
    reasons.push(
      ".verify/.verify-stamp.json digest mismatch (tampered stamp).",
    );
  }
  if (stamp.fp12 !== fp12) {
    reasons.push(
      `Stamp fingerprint ${stamp.fp12} does not match live tree fingerprint ${fp12}.`,
    );
  }
  if (!stamp.verifiedBy.endsWith(`(fp:${fp12})`)) {
    reasons.push(
      `Stamp verifiedBy "${stamp.verifiedBy}" does not match live fingerprint ${fp12}.`,
    );
  }

  if (stamp.verdict === "PASS") {
    try {
      const defaultBase = resolveBaseRef(root);
      const liveChangedFiles = listChangedFiles(root, defaultBase);
      const liveScope = classifyScope(liveChangedFiles);
      const liveLockedChanged = findLockedGateFiles(liveChangedFiles);
      const effectiveAllowGateChange =
        stamp.gateChange && liveLockedChanged.length > 0;
      const liveChecks = loadEffectiveChecks(
        root,
        defaultBase,
        effectiveAllowGateChange,
      );
      const liveTriggeredIds = [
        ...new Set(
          computeTriggeredChecks(liveChecks, liveChangedFiles).map((c) => c.id),
        ),
      ].sort(lexCompare);

      if (liveScope === "runtime" && stamp.scope !== "runtime") {
        reasons.push(
          "Stamp scope is non-runtime but branch changes include runtime paths under default base.",
        );
      }
      if (liveLockedChanged.length > 0 && !stamp.gateChange) {
        reasons.push(
          `Locked gate file(s) changed under default base without gate-change authorization: ${liveLockedChanged.join(", ")}.`,
        );
      }
      const stampedTriggeredSet = new Set(stamp.triggeredIds);
      const missingTriggered = liveTriggeredIds.filter(
        (id) => !stampedTriggeredSet.has(id),
      );
      if (missingTriggered.length > 0) {
        reasons.push(
          `Stamp is missing triggered check(s) required under default base: ${missingTriggered.join(", ")}.`,
        );
      }
    } catch (error) {
      reasons.push(error.message);
    }
  }

  try {
    const evidencePath = assertSafeVerifyPath(root, ".verify/evidence.md");
    const evidenceStat = statNoThrow(evidencePath);
    if (!evidenceStat || !evidenceStat.isFile()) {
      reasons.push(".verify/evidence.md is missing.");
    } else {
      const liveEvidenceSha = sha256Hex(readFileSync(evidencePath));
      if (liveEvidenceSha !== stamp.evidenceSha256) {
        reasons.push(".verify/evidence.md changed after stamp was minted.");
      }
    }
  } catch (error) {
    reasons.push(error.message);
  }

  if (stamp.verdict === "BLOCKED") {
    try {
      const needsHumanPath = assertSafeVerifyPath(
        root,
        ".verify/NEEDS-HUMAN.md",
      );
      const nhStat = statNoThrow(needsHumanPath);
      if (
        !nhStat ||
        !nhStat.isFile() ||
        !readFileSync(needsHumanPath, "utf8").trim()
      ) {
        reasons.push(
          "VERDICT is BLOCKED but .verify/NEEDS-HUMAN.md is missing or empty.",
        );
      }
    } catch (error) {
      reasons.push(error.message);
    }
  }

  const proofEntries = Object.entries(stamp.proofHashes);
  if (stamp.verdict === "PASS" && proofEntries.length === 0) {
    reasons.push("PASS stamp must record at least one proof artifact hash.");
  }
  for (const [relPath, expectedHash] of proofEntries) {
    const safeRel = validateSafeRelativeProofPath(relPath, fp12);
    if (!safeRel || typeof expectedHash !== "string") {
      reasons.push(`Invalid proof path in stamp: ${relPath}`);
      continue;
    }
    let fullPath;
    try {
      fullPath = assertSafeVerifyPath(root, safeRel);
    } catch (error) {
      reasons.push(error.message);
      continue;
    }
    const st = statNoThrow(fullPath);
    if (!st || !st.isFile()) {
      reasons.push(`Proof artifact missing: ${safeRel}`);
      continue;
    }
    const bytes = readFileSync(fullPath);
    if (stamp.verdict === "PASS" && bytes.length === 0) {
      reasons.push(`Proof artifact is empty: ${safeRel}`);
    }
    if (sha256Hex(bytes) !== expectedHash) {
      reasons.push(`Proof artifact modified after stamp: ${safeRel}`);
    }
  }

  if (stamp.verdict === "PASS") {
    try {
      const liveHashes = collectProofHashes(root, fp12);
      const liveKeys = Object.keys(liveHashes).sort(lexCompare);
      const stampedKeys = Object.keys(stamp.proofHashes).sort(lexCompare);
      const extraFiles = liveKeys.filter(
        (k) => !Object.hasOwn(stamp.proofHashes, k),
      );
      if (extraFiles.length > 0) {
        reasons.push(
          `Unstamped proof file(s) added after stamp: ${extraFiles.join(", ")}`,
        );
      } else if (
        liveKeys.length !== stampedKeys.length ||
        liveKeys.some((k, idx) => k !== stampedKeys[idx])
      ) {
        reasons.push("Proof artifact set does not match stamp.");
      }
    } catch (error) {
      reasons.push(error.message);
    }
  }

  return {
    ok: reasons.length === 0,
    fp12,
    projectedFp12: stamp.projectedFp12,
    verdict: stamp.verdict,
    scope: stamp.scope,
    verifiedBy: stamp.verifiedBy,
    gateChange: stamp.gateChange,
    triggeredIds: stamp.triggeredIds,
    reasons,
  };
}

export function evaluateTriggers(root, { allowGateChange = false, base } = {}) {
  const baseRef = resolveBaseRef(root, base);
  const fp12 = computeTreeFingerprint(root);
  const changedFiles = listChangedFiles(root, baseRef);
  const lockedChanged = findLockedGateFiles(changedFiles);
  if (lockedChanged.length > 0 && !allowGateChange) {
    throw new Error(
      `FAIL locked gate file changed: ${lockedChanged.join(", ")}. Pass --allow-gate-change only on human-authorized gate PRs labeled gate-change.`,
    );
  }
  const checks = loadEffectiveChecks(root, baseRef, allowGateChange);
  const triggered = computeTriggeredChecks(checks, changedFiles);
  const scope = classifyScope(changedFiles);
  return {
    baseRef,
    fp12,
    changedFiles,
    lockedChanged,
    scope,
    triggered,
  };
}

export function runStamp(root, { allowGateChange = false, base } = {}) {
  const info = evaluateTriggers(root, { allowGateChange, base });
  const { baseRef, fp12, lockedChanged, scope: actualScope, triggered } = info;
  const reasons = [];

  const evidencePath = assertSafeVerifyPath(root, ".verify/evidence.md");
  const evidenceStat = statNoThrow(evidencePath);
  if (!evidenceStat || !evidenceStat.isFile()) {
    throw new Error(".verify/evidence.md is missing.");
  }
  const evidenceBytes = readFileSync(evidencePath);
  const evidenceSha256 = sha256Hex(evidenceBytes);
  const evidenceText = evidenceBytes.toString("utf8");
  const sections = parseEvidence(evidenceText);

  if (sections["TREE-FINGERPRINT"] !== fp12) {
    reasons.push(
      `TREE-FINGERPRINT is "${sections["TREE-FINGERPRINT"] ?? ""}" (expected ${fp12}).`,
    );
  }

  const verdict = sections["VERDICT"];
  if (verdict !== "PASS" && verdict !== "FAIL" && verdict !== "BLOCKED") {
    reasons.push("VERDICT must be PASS, FAIL, or BLOCKED.");
  } else if (verdict === "FAIL") {
    reasons.push("VERDICT is FAIL.");
  } else if (verdict === "BLOCKED") {
    const needsHumanPath = assertSafeVerifyPath(root, ".verify/NEEDS-HUMAN.md");
    const nhStat = statNoThrow(needsHumanPath);
    if (
      !nhStat ||
      !nhStat.isFile() ||
      !readFileSync(needsHumanPath, "utf8").trim()
    ) {
      reasons.push(
        "VERDICT is BLOCKED; .verify/NEEDS-HUMAN.md must exist and be non-empty.",
      );
    }
  }

  if (!sections["CHANGE"]) {
    reasons.push("CHANGE section is missing or empty.");
  }

  const declaredScope = sections["SCOPE"];
  if (declaredScope !== "runtime" && declaredScope !== "non-runtime") {
    reasons.push("SCOPE must be `runtime` or `non-runtime`.");
  } else if (actualScope === "runtime" && declaredScope === "non-runtime") {
    reasons.push(
      "SCOPE claims `non-runtime` but changed files include runtime paths.",
    );
  }

  if (!sections["NOT CHECKED"]) {
    reasons.push("NOT CHECKED section is missing or empty.");
  }

  if (verdict === "PASS") {
    validateTestsSummary(sections["TESTS"], reasons);
    validateTriggeredSection(sections["TRIGGERED"], triggered, reasons);
    validateE2eSection(
      root,
      sections["E2E"],
      declaredScope,
      actualScope,
      fp12,
      reasons,
    );
  }

  const gateChange = lockedChanged.length > 0;
  const verifiedBy = parseVerifiedBy(
    sections["VERIFIED-BY"],
    fp12,
    gateChange,
    reasons,
  );

  const secretFindings = scanForSecrets(root, baseRef, fp12, {
    includeProof: verdict === "PASS",
  });
  for (const finding of secretFindings) {
    reasons.push(`Secret scan failed (${finding}).`);
  }

  if (reasons.length > 0) {
    throw new Error(
      "FAIL verification stamp rejected:\n- " + reasons.join("\n- "),
    );
  }

  const proofHashes = verdict === "PASS" ? collectProofHashes(root, fp12) : {};
  if (verdict === "PASS") {
    const proofPaths = Object.keys(proofHashes);
    if (proofPaths.length === 0) {
      throw new Error(
        `FAIL verification stamp rejected:\n- No proof artifacts found under .verify/proof/${fp12}/.`,
      );
    }
    const emptyProofs = proofPaths.filter((rel) => {
      const st = statNoThrow(assertSafeVerifyPath(root, rel));
      return !st || st.size === 0;
    });
    if (emptyProofs.length > 0) {
      throw new Error(
        `FAIL verification stamp rejected:\n- Proof artifact(s) are empty (0 bytes): ${emptyProofs.join(", ")}`,
      );
    }
  }

  const projectedFp12 =
    verdict === "PASS" ? computeProjectedWorktreeFingerprint(root, fp12) : null;
  const triggeredIds = [...new Set(triggered.map((c) => c.id))].sort(
    lexCompare,
  );
  const stampCore = {
    version: 1,
    fp12,
    projectedFp12,
    verdict,
    scope: declaredScope,
    verifiedBy,
    gateChange,
    triggeredIds,
    evidenceSha256,
    proofHashes,
  };
  const stamp = {
    ...stampCore,
    createdAt: new Date().toISOString(),
    digest: computeStampDigest(stampCore),
  };

  writeAtomicVerify(
    root,
    ".verify/.verify-stamp.json",
    JSON.stringify(stamp, null, 2) + "\n",
  );
  return stamp;
}

export function writeBlockedEscalation(
  root,
  { fp12, scope, reason = "Verification did not reach PASS" } = {},
) {
  const effectiveFp12 = fp12 || computeTreeFingerprint(root);
  let effectiveScope =
    scope === "runtime" || scope === "non-runtime" ? scope : null;
  if (!effectiveScope) {
    try {
      const baseRef = resolveBaseRef(root);
      effectiveScope = classifyScope(listChangedFiles(root, baseRef));
    } catch {
      effectiveScope = "non-runtime";
    }
  }

  const nhPath = assertSafeVerifyPath(root, ".verify/NEEDS-HUMAN.md");
  const nhStat = statNoThrow(nhPath);
  const hasNeedsHuman =
    Boolean(nhStat && nhStat.isFile()) &&
    readFileSync(nhPath, "utf8").trim().length > 0;
  if (!hasNeedsHuman) {
    const defaultNeedsHuman = [
      `## Verification Blocked (${new Date().toISOString()})`,
      `- Tree fingerprint: ${effectiveFp12}`,
      `- Reason: ${reason}`,
      "- Action needed: Resolve verification failures or run `node scripts/verify-check.mjs stamp` before committing.",
      "",
    ].join("\n");
    writeAtomicVerify(root, ".verify/NEEDS-HUMAN.md", defaultNeedsHuman);
  }

  const evidencePath = assertSafeVerifyPath(root, ".verify/evidence.md");
  const evStat = statNoThrow(evidencePath);
  const existingRaw =
    evStat && evStat.isFile() ? readFileSync(evidencePath, "utf8") : null;

  let preserveExisting = false;
  let finalScope = effectiveScope;
  let finalVerifiedBy = `blocked (fp:${effectiveFp12})`;

  if (existingRaw !== null) {
    let parsed = null;
    let parseFailed = false;
    try {
      parsed = parseEvidence(existingRaw);
    } catch {
      parseFailed = true;
    }

    if (
      existingRaw.trim().length > 0 &&
      (parseFailed || !parsed || Object.keys(parsed).length === 0)
    ) {
      writeAtomicVerify(root, ".verify/evidence.malformed.md", existingRaw);
    } else if (
      !parseFailed &&
      parsed &&
      parsed["TREE-FINGERPRINT"] === effectiveFp12 &&
      parsed["VERDICT"] === "BLOCKED"
    ) {
      const parsedScope = parsed["SCOPE"];
      const candidateVerifiedBy = (parsed["VERIFIED-BY"] ?? "")
        .replace(/^Verified-by:\s*/i, "")
        .trim();
      if (
        (parsedScope === "runtime" || parsedScope === "non-runtime") &&
        candidateVerifiedBy.endsWith(`(fp:${effectiveFp12})`)
      ) {
        preserveExisting = true;
        finalScope = parsedScope;
        finalVerifiedBy = candidateVerifiedBy;
      }
    }
  }

  if (!preserveExisting) {
    const content = [
      `TREE-FINGERPRINT: ${effectiveFp12}`,
      "VERDICT: BLOCKED",
      "CHANGE: Escalated by stop-gate after 3 consecutive failed verification attempts",
      `SCOPE: ${finalScope}`,
      "TESTS: Blocked before PASS verification completed",
      "TRIGGERED: Blocked (see .verify/NEEDS-HUMAN.md)",
      "E2E: Blocked (see .verify/NEEDS-HUMAN.md)",
      `NOT CHECKED: ${reason}`,
      `VERIFIED-BY: ${finalVerifiedBy}`,
      "",
    ].join("\n");
    writeAtomicVerify(root, ".verify/evidence.md", content);
  }

  const evidenceSha256 = sha256Hex(readFileSync(evidencePath));
  const proofHashes = {};
  const stampCore = {
    version: 1,
    fp12: effectiveFp12,
    projectedFp12: null,
    verdict: "BLOCKED",
    scope: finalScope,
    verifiedBy: finalVerifiedBy,
    gateChange: false,
    triggeredIds: [],
    evidenceSha256,
    proofHashes,
  };
  const stamp = {
    ...stampCore,
    createdAt: new Date().toISOString(),
    digest: computeStampDigest(stampCore),
  };
  writeAtomicVerify(
    root,
    ".verify/.verify-stamp.json",
    JSON.stringify(stamp, null, 2) + "\n",
  );
  return stamp;
}

function parseCliArgs(argv) {
  const [command, ...rest] = argv;
  let allowGateChange = false;
  let base;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "--allow-gate-change") {
      allowGateChange = true;
    } else if (arg === "--base") {
      if (i + 1 >= rest.length) {
        throw new Error("--base requires a git ref argument.");
      }
      base = rest[++i];
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { command, allowGateChange, base };
}

function main() {
  try {
    const { command, allowGateChange, base } = parseCliArgs(
      process.argv.slice(2),
    );
    const root = resolveRepoRoot(process.cwd());

    if (command === "triggers") {
      const info = evaluateTriggers(root, { allowGateChange, base });
      const lines = [
        `TREE-FINGERPRINT: ${info.fp12}`,
        `BASE: ${info.baseRef ?? "(unborn)"}`,
        `SCOPE: ${info.scope}`,
        `LOCKED-GATE-FILES: ${info.lockedChanged.length ? info.lockedChanged.join(", ") : "none"}`,
        `CHANGED-FILES (${info.changedFiles.length}):${info.changedFiles.length ? "" : " none"}`,
        ...info.changedFiles.map((f) => `  - ${f}`),
        `TRIGGERED-CHECKS (${info.triggered.length}):${info.triggered.length ? "" : " none"}`,
        ...info.triggered.map((c) => `  - ${c.id}: ${c.check} (${c.why})`),
      ];
      console.log(lines.join("\n"));
      return;
    }

    if (command === "stamp") {
      const stamp = runStamp(root, { allowGateChange, base });
      console.log(
        `verify-check: STAMPED (${stamp.verdict}; scope=${stamp.scope}; fp=${stamp.fp12})\nVerified-by: ${stamp.verifiedBy}`,
      );
      return;
    }

    if (command === "status") {
      if (allowGateChange || base) {
        throw new Error(
          "status does not accept --allow-gate-change or --base.",
        );
      }
      const status = verifyStatus(root);
      if (status.ok) {
        console.log(
          `verify-check: OK (${status.verdict}; scope=${status.scope}; fp=${status.fp12}; Verified-by: ${status.verifiedBy})`,
        );
        return;
      }
      console.error(
        `verify-check: FAIL (fp=${status.fp12})\n- ${status.reasons.join("\n- ")}`,
      );
      process.exitCode = 1;
      return;
    }

    throw new Error(
      "Usage: node scripts/verify-check.mjs triggers [--allow-gate-change] [--base <ref>] | stamp [--allow-gate-change] [--base <ref>] | status",
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

const isMain =
  Boolean(process.argv[1]) &&
  realpathSync.native(resolve(process.argv[1])) ===
    realpathSync.native(fileURLToPath(import.meta.url));

if (isMain) {
  main();
}
