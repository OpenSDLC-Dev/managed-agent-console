// Cross-host PreToolUse verification gate. Node 24 built-ins + git CLI only.
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as verifyCheck from "../../scripts/verify-check.mjs";

const {
  appendGateLog,
  computeIndexFingerprint,
  git,
  readGateMode,
  resolveRepoRoot,
  verifyStatus,
} = verifyCheck;

const HOSTS = new Set(["claude", "codex", "antigravity"]);
const STAMP_REL = ".verify/.verify-stamp.json";

const FILE_WRITE_TOOLS = new Set([
  "Write",
  "Edit",
  "MultiEdit",
  "apply_patch",
  "write_file",
  "edit_file",
  "NotebookEdit",
  "replace_file_content",
  "multi_replace_file_content",
]);

const GIT_VALUE_GLOBAL_FLAGS = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
]);

const SHELL_PREFIX_KEYWORDS = new Set([
  "then",
  "else",
  "elif",
  "do",
  "if",
  "while",
  "until",
  "!",
  "time",
  "exec",
  "command",
  "builtin",
  "nohup",
]);

const ENV_VALUE_FLAGS = new Set([
  "-u",
  "--unset",
  "-C",
  "--chdir",
  "-S",
  "--split-string",
]);

const STAMP_WRITE_COMMANDS = new Set([
  "cp",
  "mv",
  "rm",
  "tee",
  "touch",
  "ln",
  "dd",
  "truncate",
  "install",
  "chmod",
  "sed",
  "perl",
  "ruby",
  "awk",
  "patch",
  "set-content",
  "out-file",
  "add-content",
  "new-item",
  "copy-item",
  "move-item",
  "remove-item",
]);

const BENIGN_PRE_COMMIT_COMMANDS = new Set([
  "cd",
  "pwd",
  "echo",
  "printf",
  "cat",
  "true",
]);

const GIT_COMMIT_VALUE_LONG_FLAGS = new Set([
  "--message",
  "--file",
  "--trailer",
  "--reuse-message",
  "--reedit-message",
  "--fixup",
  "--squash",
  "--template",
  "--author",
  "--date",
  "--cleanup",
  "--pathspec-from-file",
]);

function respondAllow(host) {
  if (host === "antigravity") {
    console.log(JSON.stringify({ decision: "allow" }));
  }
}

function respondDeny(host, reason) {
  if (host === "antigravity") {
    console.log(JSON.stringify({ decision: "deny", reason }));
    return;
  }
  console.log(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason,
      },
    }),
  );
}

function statNoThrow(filePath) {
  return lstatSync(filePath, { throwIfNoEntry: false });
}

function normalizePathForStampCompare(input) {
  return input
    .replaceAll("\\", "/")
    .trim()
    .replace(/:[^/]*$/, "")
    .split("/")
    .map((seg) => seg.replace(/[. ]+$/, ""))
    .join("/")
    .toLowerCase();
}

function isStampPath(candidate, root, cwd) {
  if (typeof candidate !== "string" || !candidate.trim()) return false;
  const normalized = normalizePathForStampCompare(candidate);
  if (
    normalized === STAMP_REL ||
    normalized.endsWith("/" + STAMP_REL) ||
    normalized === "./" + STAMP_REL
  ) {
    return true;
  }
  if (!root) return false;
  try {
    const cleaned = candidate
      .trim()
      .replace(/:[^/\\]*$/, "")
      .replace(/[. ]+$/, "");
    const abs = resolve(cwd || root, cleaned);
    let existing = abs;
    while (!statNoThrow(existing) && existing !== dirname(existing)) {
      existing = dirname(existing);
    }
    const real = resolve(
      realpathSync.native(existing),
      relative(existing, abs),
    );
    const rel = normalizePathForStampCompare(relative(root, real));
    return rel === STAMP_REL;
  } catch {
    return false;
  }
}

function collectToolFilePaths(toolName, args) {
  const paths = [];
  if (!args || typeof args !== "object") return paths;
  for (const key of [
    "file_path",
    "path",
    "filePath",
    "target_file",
    "TargetFile",
    "Path",
    "AbsolutePath",
    "notebook_path",
  ]) {
    if (typeof args[key] === "string") paths.push(args[key]);
  }
  if (Array.isArray(args.edits)) {
    for (const edit of args.edits) {
      if (edit && typeof edit.file_path === "string")
        paths.push(edit.file_path);
    }
  }
  if (toolName === "apply_patch") {
    const patchText =
      typeof args.patch === "string"
        ? args.patch
        : typeof args.input === "string"
          ? args.input
          : "";
    if (patchText) {
      for (const m of patchText.matchAll(
        /^\*{3}\s+(?:(?:Add|Update|Delete)\s+File|Move to(?:\s+File)?):\s*(.+)$/gm,
      )) {
        paths.push(m[1].trim());
      }
    }
  }
  return paths;
}

function decodeAnsiCString(raw) {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === "\\" && i + 1 < raw.length) {
      const next = raw[++i];
      if (next === "n") out += "\n";
      else if (next === "r") out += "\r";
      else if (next === "t") out += "\t";
      else if (next === "\\") out += "\\";
      else if (next === "'") out += "'";
      else if (next === '"') out += '"';
      else out += "\\" + next;
    } else {
      out += raw[i];
    }
  }
  return out;
}

function unwrapCommandSubHeredoc(value) {
  const trimmed = value.trim();
  if (!trimmed.startsWith("$(") || !trimmed.endsWith(")")) return null;
  const inner = trimmed.slice(2, -1);
  const m =
    /^\s*cat\s+<<(-?)\s*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([A-Za-z0-9_.-]+))\s*\r?\n([\s\S]*)$/.exec(
      inner,
    );
  if (!m) return null;
  const stripTabs = m[1] === "-";
  const delim = m[2] ?? m[3] ?? m[4];
  const restLines = m[5].replaceAll("\r\n", "\n").split("\n");
  const bodyLines = [];
  for (const line of restLines) {
    const check = stripTabs ? line.replace(/^\t+/, "") : line;
    if (check.trimEnd() === delim) {
      return bodyLines.join("\n");
    }
    bodyLines.push(stripTabs ? line.replace(/^\t+/, "") : line);
  }
  return null;
}

function decodeCommitMessageArg(raw) {
  return unwrapCommandSubHeredoc(raw) ?? raw;
}

function readShellWord(text, startIdx) {
  let i = startIdx;
  while (i < text.length && (text[i] === " " || text[i] === "\t")) i++;
  let value = "";
  let inSingle = false;
  let inDouble = false;
  while (i < text.length) {
    const ch = text[i];
    if (inSingle) {
      if (ch === "'") inSingle = false;
      else value += ch;
      i++;
      continue;
    }
    if (inDouble) {
      if (ch === "\\" && i + 1 < text.length) {
        const next = text[i + 1];
        value += ['"', "\\", "$", "`"].includes(next) ? next : ch + next;
        i += 2;
        continue;
      }
      if (ch === '"') inDouble = false;
      else value += ch;
      i++;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      i++;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      i++;
      continue;
    }
    if (ch === "\\" && i + 1 < text.length) {
      value += text[i + 1];
      i += 2;
      continue;
    }
    if (/[\s;&|(){}<>\n]/.test(ch)) break;
    value += ch;
    i++;
  }
  return { value, nextIdx: i };
}

function parseShellSegments(commandLine) {
  const text = commandLine.replaceAll("\r\n", "\n");
  const segments = [];
  let tokens = [];
  let current = "";
  let hasToken = false;
  let pendingHeredocs = [];
  let heredocBodies = [];
  let redirects = [];
  let nestedCommands = [];
  let inSingle = false;
  let inDouble = false;
  let parenDepth = 0;
  let subStart = -1;
  let i = 0;

  const pushToken = () => {
    if (hasToken) {
      tokens.push(current);
      current = "";
      hasToken = false;
    }
  };

  const pushSegment = (op) => {
    pushToken();
    if (
      tokens.length > 0 ||
      redirects.length > 0 ||
      nestedCommands.length > 0
    ) {
      segments.push({
        tokens,
        heredocs: heredocBodies,
        redirects,
        nestedCommands,
        op,
      });
      tokens = [];
      heredocBodies = [];
      redirects = [];
      nestedCommands = [];
    }
  };

  const consumeHeredocs = () => {
    while (pendingHeredocs.length > 0 && i < text.length) {
      const { delim, stripTabs } = pendingHeredocs.shift();
      const bodyLines = [];
      while (i < text.length) {
        const nl = text.indexOf("\n", i);
        const line = nl === -1 ? text.slice(i) : text.slice(i, nl);
        i = nl === -1 ? text.length : nl + 1;
        const candidate = stripTabs ? line.replace(/^\t+/, "") : line;
        if (candidate === delim) break;
        bodyLines.push(candidate);
      }
      heredocBodies.push(bodyLines.join("\n"));
    }
  };

  const recordSubcommand = (inner) => {
    if (!inner.trim()) return;
    if (unwrapCommandSubHeredoc(`$(${inner})`) !== null) return;
    nestedCommands.push(inner);
  };

  while (i < text.length) {
    const ch = text[i];

    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      } else {
        current += ch;
      }
      i++;
      continue;
    }

    if (inDouble) {
      if (ch === "\\" && i + 1 < text.length) {
        const next = text[i + 1];
        if (next === "\n") {
          i += 2;
          continue;
        }
        if (next === '"' || next === "\\" || next === "$" || next === "`") {
          current += next;
        } else {
          current += ch + next;
        }
        i += 2;
        continue;
      }
      if (parenDepth === 0 && ch === "`") {
        let j = i + 1;
        let inner = "";
        while (j < text.length && text[j] !== "`") {
          if (text[j] === "\\" && j + 1 < text.length) {
            inner += text[j + 1];
            j += 2;
            continue;
          }
          inner += text[j++];
        }
        recordSubcommand(inner);
        current += "`" + inner + "`";
        i = j < text.length ? j + 1 : j;
        continue;
      }
      if (ch === "$" && text[i + 1] === "(") {
        if (parenDepth === 0) subStart = i + 2;
        parenDepth++;
        current += "$(";
        i += 2;
        continue;
      }
      if (parenDepth > 0) {
        if (ch === "(") parenDepth++;
        else if (ch === ")") {
          parenDepth--;
          if (parenDepth === 0 && subStart !== -1) {
            recordSubcommand(text.slice(subStart, i));
            subStart = -1;
          }
        }
        current += ch;
        i++;
        continue;
      }
      if (ch === '"') {
        inDouble = false;
        i++;
        continue;
      }
      current += ch;
      i++;
      continue;
    }

    if (parenDepth > 0) {
      if (ch === "(") parenDepth++;
      else if (ch === ")") {
        parenDepth--;
        if (parenDepth === 0 && subStart !== -1) {
          recordSubcommand(text.slice(subStart, i));
          subStart = -1;
        }
      }
      current += ch;
      i++;
      continue;
    }

    if (ch === "#" && !hasToken) {
      const nl = text.indexOf("\n", i);
      if (nl === -1) break;
      i = nl;
      continue;
    }

    if (ch === "`") {
      hasToken = true;
      let j = i + 1;
      let inner = "";
      while (j < text.length && text[j] !== "`") {
        if (text[j] === "\\" && j + 1 < text.length) {
          inner += text[j + 1];
          j += 2;
          continue;
        }
        inner += text[j++];
      }
      recordSubcommand(inner);
      current += "`" + inner + "`";
      i = j < text.length ? j + 1 : j;
      continue;
    }

    if (ch === "$" && text[i + 1] === "'") {
      hasToken = true;
      i += 2;
      let raw = "";
      while (i < text.length) {
        if (text[i] === "\\" && i + 1 < text.length) {
          raw += text[i] + text[i + 1];
          i += 2;
          continue;
        }
        if (text[i] === "'") {
          i++;
          break;
        }
        raw += text[i++];
      }
      current += decodeAnsiCString(raw);
      continue;
    }

    if (ch === "$" && text[i + 1] === "(") {
      hasToken = true;
      subStart = i + 2;
      parenDepth = 1;
      current += "$(";
      i += 2;
      continue;
    }

    if (ch === "'") {
      hasToken = true;
      inSingle = true;
      i++;
      continue;
    }

    if (ch === '"') {
      hasToken = true;
      inDouble = true;
      i++;
      continue;
    }

    if (ch === "\\" && i + 1 < text.length) {
      const next = text[i + 1];
      if (next === "\n") {
        i += 2;
        continue;
      }
      hasToken = true;
      current += next;
      i += 2;
      continue;
    }

    if (ch === "<" && text[i + 1] === "<" && text[i + 2] !== "<") {
      pushToken();
      i += 2;
      let stripTabs = false;
      if (text[i] === "-") {
        stripTabs = true;
        i++;
      }
      while (i < text.length && (text[i] === " " || text[i] === "\t")) i++;
      let delim = "";
      if (text[i] === "'" || text[i] === '"') {
        const quote = text[i++];
        while (i < text.length && text[i] !== quote) delim += text[i++];
        if (text[i] === quote) i++;
      } else {
        while (i < text.length && !/[\s;&|(){}<>]/.test(text[i])) {
          if (text[i] === "\\" && i + 1 < text.length) i++;
          delim += text[i++];
        }
      }
      if (delim) {
        pendingHeredocs.push({ delim, stripTabs });
      }
      continue;
    }

    // Output / read-write redirections: >, >>, >|, &>, &>>, <>, 1>, 2>, etc.
    const isFdPrefix =
      hasToken &&
      /^\d+$/.test(current) &&
      (ch === ">" || (ch === "<" && text[i + 1] === ">"));
    const isAmpRedirect = ch === "&" && text[i + 1] === ">";
    const isOutRedirect =
      ch === ">" || (ch === "<" && text[i + 1] === ">") || isAmpRedirect;

    if (isOutRedirect) {
      if (isFdPrefix) {
        current = "";
        hasToken = false;
      } else {
        pushToken();
      }
      let op = ch;
      i++;
      if (op === "&" && text[i] === ">") {
        op = "&>";
        i++;
        if (text[i] === ">") {
          op = "&>>";
          i++;
        }
      } else if (
        op === ">" &&
        (text[i] === ">" || text[i] === "|" || text[i] === "&")
      ) {
        op += text[i++];
      } else if (op === "<" && text[i] === ">") {
        op = "<>";
        i++;
      }
      const { value: target, nextIdx } = readShellWord(text, i);
      i = nextIdx;
      if (target && op !== ">&") {
        redirects.push({ op, target });
      }
      continue;
    }

    if (ch === "\n") {
      i++;
      if (pendingHeredocs.length > 0) {
        consumeHeredocs();
      }
      pushSegment("\n");
      continue;
    }

    if (ch === "&" && text[i + 1] === "&") {
      i += 2;
      pushSegment("&&");
      continue;
    }
    if (ch === "|" && text[i + 1] === "|") {
      i += 2;
      pushSegment("||");
      continue;
    }
    if (
      ch === ";" ||
      ch === "|" ||
      ch === "&" ||
      ch === "(" ||
      ch === ")" ||
      ch === "{" ||
      ch === "}"
    ) {
      i++;
      pushSegment(ch);
      continue;
    }

    if (ch === " " || ch === "\t") {
      pushToken();
      i++;
      continue;
    }

    hasToken = true;
    current += ch;
    i++;
  }

  pushSegment(null);
  return segments;
}

function binaryName(token) {
  return token.replaceAll("\\", "/").split("/").pop()?.toLowerCase() ?? "";
}

function isGitBinary(token) {
  const base = binaryName(token);
  return base === "git" || base === "git.exe";
}

function isShellBinary(token) {
  const base = binaryName(token).replace(/\.exe$/, "");
  return (
    base === "sh" ||
    base === "bash" ||
    base === "zsh" ||
    base === "dash" ||
    base === "pwsh" ||
    base === "powershell"
  );
}

function isStampWriteBinary(token) {
  const base = binaryName(token).replace(/\.exe$/, "");
  if (STAMP_WRITE_COMMANDS.has(base)) return true;
  if (/^python\d*(?:\.\d+)*$/.test(base)) return true;
  if (base === "node" || base === "nodejs") return true;
  return false;
}

function stripCommandPrefixes(tokens) {
  let idx = 0;
  while (idx < tokens.length) {
    const tok = tokens[idx];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) {
      idx++;
      continue;
    }
    if (SHELL_PREFIX_KEYWORDS.has(tok)) {
      idx++;
      if (tok === "command" || tok === "time") {
        while (idx < tokens.length && tokens[idx].startsWith("-")) idx++;
      }
      continue;
    }
    if (binaryName(tok) === "env") {
      idx++;
      while (idx < tokens.length) {
        const arg = tokens[idx];
        if (arg === "--") {
          idx++;
          break;
        }
        if (ENV_VALUE_FLAGS.has(arg)) {
          idx += 2;
          continue;
        }
        if (arg.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(arg)) {
          idx++;
          continue;
        }
        break;
      }
      continue;
    }
    break;
  }
  return idx;
}

function getVerifyCheckNodeSubcommand(tokens, cmdIdx) {
  const base = binaryName(tokens[cmdIdx]).replace(/\.exe$/, "");
  if (base !== "node" && base !== "nodejs") return null;
  let idx = cmdIdx + 1;
  while (idx < tokens.length && tokens[idx].startsWith("-")) {
    const opt = tokens[idx];
    if (opt === "-e" || opt === "--eval" || opt === "-p" || opt === "--print") {
      return null;
    }
    idx++;
  }
  if (idx >= tokens.length) return null;
  const scriptNorm = tokens[idx].replaceAll("\\", "/");
  if (
    scriptNorm !== "scripts/verify-check.mjs" &&
    !scriptNorm.endsWith("/scripts/verify-check.mjs")
  ) {
    return null;
  }
  return tokens[idx + 1] ?? "";
}

function isVerifyCheckNodeInvocation(tokens, cmdIdx) {
  return getVerifyCheckNodeSubcommand(tokens, cmdIdx) !== null;
}

function hasMutatingRedirect(seg) {
  for (const redir of seg.redirects ?? []) {
    const target = (redir.target ?? "").trim();
    if (!target) continue;
    const lower = target.toLowerCase();
    if (lower !== "/dev/null" && lower !== "nul") {
      return true;
    }
  }
  return false;
}

function decodePrintfEscapes(str) {
  let out = "";
  for (let i = 0; i < str.length; i++) {
    if (str[i] === "\\" && i + 1 < str.length) {
      const next = str[++i];
      if (next === "n") out += "\n";
      else if (next === "r") out += "\r";
      else if (next === "t") out += "\t";
      else if (next === "\\") out += "\\";
      else if (next === '"') out += '"';
      else if (next === "'") out += "'";
      else out += "\\" + next;
    } else {
      out += str[i];
    }
  }
  return out;
}

function formatPrintf(format, args) {
  if (typeof format !== "string") return "";
  let argIdx = 0;
  let out = "";
  const maxPasses = Math.max(1, args.length + 1);
  for (let pass = 0; pass < maxPasses; pass++) {
    const startArgIdx = argIdx;
    for (let i = 0; i < format.length; i++) {
      const ch = format[i];
      if (ch === "\\" && i + 1 < format.length) {
        const next = format[++i];
        if (next === "n") out += "\n";
        else if (next === "r") out += "\r";
        else if (next === "t") out += "\t";
        else if (next === "\\") out += "\\";
        else if (next === '"') out += '"';
        else if (next === "'") out += "'";
        else out += "\\" + next;
        continue;
      }
      if (ch === "%" && i + 1 < format.length) {
        const spec = format[++i];
        if (spec === "%") {
          out += "%";
        } else if (spec === "s") {
          out += argIdx < args.length ? args[argIdx++] : "";
        } else if (spec === "b") {
          out +=
            argIdx < args.length ? decodePrintfEscapes(args[argIdx++]) : "";
        } else if (spec === "d" || spec === "i" || spec === "u") {
          const val = argIdx < args.length ? Number(args[argIdx++]) : 0;
          out += String(Number.isFinite(val) ? Math.trunc(val) : 0);
        } else {
          out += "%" + spec;
        }
        continue;
      }
      out += ch;
    }
    if (argIdx >= args.length || argIdx === startArgIdx) {
      break;
    }
  }
  return out;
}

function inspectSegments(
  segments,
  initialCwd,
  root,
  depth = 0,
  { hadMutation = false, gitAdds = [] } = {},
) {
  const commits = [];
  let stampWriteFound = false;
  let hasNonBenign = false;
  if (depth > 3) {
    return { commits, stampWriteFound, hasNonBenign: true };
  }

  let currentCwd = initialCwd;
  let sawMutatingBeforeCommit = hadMutation;
  const precedingGitAdds = [...gitAdds];

  for (let segIdx = 0; segIdx < segments.length; segIdx++) {
    const seg = segments[segIdx];

    for (const redir of seg.redirects ?? []) {
      if (isStampPath(redir.target, root, currentCwd)) {
        stampWriteFound = true;
      }
    }

    const segMutatesViaRedirect = hasMutatingRedirect(seg);

    for (const nested of seg.nestedCommands ?? []) {
      const sub = inspectSegments(
        parseShellSegments(nested),
        currentCwd,
        root,
        depth + 1,
        { hadMutation: sawMutatingBeforeCommit, gitAdds: precedingGitAdds },
      );
      if (sub.stampWriteFound) stampWriteFound = true;
      if (sub.hasNonBenign) {
        sawMutatingBeforeCommit = true;
        hasNonBenign = true;
      }
      commits.push(...sub.commits);
    }

    const tokens = seg.tokens ?? [];
    const cmdIdx = stripCommandPrefixes(tokens);
    if (cmdIdx >= tokens.length) {
      if (segMutatesViaRedirect) {
        sawMutatingBeforeCommit = true;
        hasNonBenign = true;
      }
      continue;
    }

    const cmdToken = tokens[cmdIdx];
    const cmdBase = binaryName(cmdToken).replace(/\.exe$/, "");

    if (cmdBase === "cd") {
      let targetIdx = cmdIdx + 1;
      while (targetIdx < tokens.length && tokens[targetIdx].startsWith("-")) {
        if (tokens[targetIdx] === "--") {
          targetIdx++;
          break;
        }
        if (tokens[targetIdx] === "-") break;
        targetIdx++;
      }
      const dir = tokens[targetIdx];
      if (dir && dir !== "-" && !dir.startsWith("$") && !dir.startsWith("~")) {
        currentCwd = resolve(currentCwd, dir);
      }
      if (segMutatesViaRedirect) {
        sawMutatingBeforeCommit = true;
        hasNonBenign = true;
      }
      continue;
    }

    if (
      isStampWriteBinary(cmdToken) &&
      !isVerifyCheckNodeInvocation(tokens, cmdIdx)
    ) {
      for (let j = cmdIdx + 1; j < tokens.length; j++) {
        const arg = tokens[j];
        if (
          isStampPath(arg, root, currentCwd) ||
          /\.verify-stamp\.json\b/i.test(arg.replaceAll("\\", "/"))
        ) {
          stampWriteFound = true;
          break;
        }
      }
    }

    if (isShellBinary(cmdToken)) {
      const isPowerShell = cmdBase === "pwsh" || cmdBase === "powershell";
      let foundWrappedCommand = false;
      for (let j = cmdIdx + 1; j < tokens.length - 1; j++) {
        const flagMatch = isPowerShell
          ? /^-(?:c|command)$/i.test(tokens[j])
          : /^-[a-zA-Z]*c$/.test(tokens[j]);
        if (flagMatch) {
          foundWrappedCommand = true;
          const sub = inspectSegments(
            parseShellSegments(tokens[j + 1]),
            currentCwd,
            root,
            depth + 1,
            { hadMutation: sawMutatingBeforeCommit, gitAdds: precedingGitAdds },
          );
          if (sub.stampWriteFound) stampWriteFound = true;
          if (sub.hasNonBenign || sub.commits.length === 0) {
            sawMutatingBeforeCommit = true;
            hasNonBenign = true;
          }
          commits.push(...sub.commits);
          break;
        }
      }
      if (!foundWrappedCommand || segMutatesViaRedirect) {
        sawMutatingBeforeCommit = true;
        hasNonBenign = true;
      }
      continue;
    }

    if (!isGitBinary(cmdToken)) {
      const isBenign =
        !segMutatesViaRedirect &&
        (BENIGN_PRE_COMMIT_COMMANDS.has(cmdBase) ||
          getVerifyCheckNodeSubcommand(tokens, cmdIdx) === "status");
      if (!isBenign) {
        sawMutatingBeforeCommit = true;
        hasNonBenign = true;
      }
      continue;
    }

    let idx = cmdIdx + 1;

    let gitCwd = null;
    let gitLiteralPathspecs = false;
    while (idx < tokens.length && tokens[idx].startsWith("-")) {
      const opt = tokens[idx];
      if (opt === "--") {
        idx++;
        break;
      }
      if (opt === "--literal-pathspecs") {
        gitLiteralPathspecs = true;
        idx++;
        continue;
      }
      if (opt === "--no-literal-pathspecs") {
        gitLiteralPathspecs = false;
        idx++;
        continue;
      }
      if (GIT_VALUE_GLOBAL_FLAGS.has(opt)) {
        if (opt === "-C" && idx + 1 < tokens.length) {
          gitCwd = gitCwd
            ? resolve(currentCwd, gitCwd, tokens[idx + 1])
            : tokens[idx + 1];
        }
        idx += 2;
        continue;
      }
      if (opt.startsWith("-C") && opt.length > 2) {
        const val = opt.slice(2);
        gitCwd = gitCwd ? resolve(currentCwd, gitCwd, val) : val;
        idx++;
        continue;
      }
      if (opt.startsWith("-c") && opt.length > 2) {
        idx++;
        continue;
      }
      idx++;
    }

    if (idx >= tokens.length) {
      if (segMutatesViaRedirect) {
        sawMutatingBeforeCommit = true;
        hasNonBenign = true;
      }
      continue;
    }
    const subcommand = tokens[idx];
    if (subcommand === "add" || subcommand === "stage") {
      if (segMutatesViaRedirect) {
        sawMutatingBeforeCommit = true;
        hasNonBenign = true;
      }
      precedingGitAdds.push({
        effectiveCwd: currentCwd,
        gitCwd,
        literalPathspecs: gitLiteralPathspecs,
        args: tokens.slice(idx + 1),
      });
      continue;
    }
    if (subcommand === "status") {
      if (segMutatesViaRedirect) {
        sawMutatingBeforeCommit = true;
        hasNonBenign = true;
      }
      continue;
    }
    if (subcommand === "diff") {
      const diffArgs = tokens.slice(idx + 1);
      const writesOutput = diffArgs.some(
        (a) => a === "--output" || a.startsWith("--output="),
      );
      if (segMutatesViaRedirect || writesOutput) {
        sawMutatingBeforeCommit = true;
        hasNonBenign = true;
      }
      continue;
    }
    if (subcommand !== "commit") {
      sawMutatingBeforeCommit = true;
      hasNonBenign = true;
      continue;
    }
    idx++;

    let hasNoVerify = false;
    let isDryRun = false;
    let all = false;
    let include = false;
    let amend = false;
    let noEdit = false;
    let hasPathspecFromFile = false;
    const messages = [];
    const trailers = [];
    const pathspecs = [];
    let messageFile = null;

    while (idx < tokens.length) {
      const arg = tokens[idx];
      if (arg === "--") {
        pathspecs.push(...tokens.slice(idx + 1));
        break;
      }
      if (arg === "--dry-run") {
        isDryRun = true;
        idx++;
        continue;
      }
      if (/^--no-ver(?:i(?:f(?:y)?)?)?$/.test(arg)) {
        hasNoVerify = true;
        idx++;
        continue;
      }
      if (arg === "--all") {
        all = true;
        idx++;
        continue;
      }
      if (arg === "--include") {
        include = true;
        idx++;
        continue;
      }
      if (arg === "--amend") {
        amend = true;
        idx++;
        continue;
      }
      if (arg === "--no-edit") {
        noEdit = true;
        idx++;
        continue;
      }
      if (arg === "--pathspec-from-file") {
        hasPathspecFromFile = true;
        idx += idx + 1 < tokens.length ? 2 : 1;
        continue;
      }
      if (arg.startsWith("--pathspec-from-file=")) {
        hasPathspecFromFile = true;
        idx++;
        continue;
      }
      if (arg === "--message" || arg === "-m") {
        if (idx + 1 < tokens.length) {
          messages.push(decodeCommitMessageArg(tokens[idx + 1]));
          idx += 2;
        } else {
          idx++;
        }
        continue;
      }
      if (arg.startsWith("--message=")) {
        messages.push(decodeCommitMessageArg(arg.slice("--message=".length)));
        idx++;
        continue;
      }
      if (arg === "--trailer") {
        if (idx + 1 < tokens.length) {
          trailers.push(tokens[idx + 1]);
          idx += 2;
        } else {
          idx++;
        }
        continue;
      }
      if (arg.startsWith("--trailer=")) {
        trailers.push(arg.slice("--trailer=".length));
        idx++;
        continue;
      }
      if (arg === "--file" || arg === "-F") {
        if (idx + 1 < tokens.length) {
          messageFile = tokens[idx + 1];
          idx += 2;
        } else {
          idx++;
        }
        continue;
      }
      if (arg.startsWith("--file=")) {
        messageFile = arg.slice("--file=".length);
        idx++;
        continue;
      }
      if (GIT_COMMIT_VALUE_LONG_FLAGS.has(arg)) {
        idx += idx + 1 < tokens.length ? 2 : 1;
        continue;
      }
      if (arg.startsWith("--")) {
        idx++;
        continue;
      }
      if (arg.startsWith("-") && arg.length > 1) {
        const cluster = arg.slice(1);
        for (let k = 0; k < cluster.length; k++) {
          const flag = cluster[k];
          if (flag === "n") {
            hasNoVerify = true;
          } else if (flag === "a") {
            all = true;
          } else if (flag === "i") {
            include = true;
          } else if (flag === "m") {
            const rest = cluster.slice(k + 1);
            if (rest.length > 0) {
              messages.push(decodeCommitMessageArg(rest));
            } else if (idx + 1 < tokens.length) {
              messages.push(decodeCommitMessageArg(tokens[++idx]));
            }
            break;
          } else if (flag === "F") {
            const rest = cluster.slice(k + 1);
            if (rest.length > 0) {
              messageFile = rest;
            } else if (idx + 1 < tokens.length) {
              messageFile = tokens[++idx];
            }
            break;
          } else if (flag === "c" || flag === "C" || flag === "t") {
            if (k + 1 === cluster.length && idx + 1 < tokens.length) {
              idx++;
            }
            break;
          } else if (flag === "u" || flag === "S") {
            // In Git, -u and -S only accept a stuck argument, never a separate token.
            break;
          }
        }
        idx++;
        continue;
      }
      pathspecs.push(arg);
      idx++;
    }

    if (isDryRun) {
      if (segMutatesViaRedirect) {
        sawMutatingBeforeCommit = true;
        hasNonBenign = true;
      }
      continue;
    }

    let pipedStdin = null;
    if (
      segIdx > 0 &&
      segments[segIdx - 1].op === "|" &&
      (segments[segIdx - 1].tokens?.length ?? 0) >= 2
    ) {
      const prev = segments[segIdx - 1].tokens;
      const prevCmdIdx = stripCommandPrefixes(prev);
      const prevBin =
        prevCmdIdx < prev.length
          ? binaryName(prev[prevCmdIdx]).replace(/\.exe$/, "")
          : "";
      if (prevBin === "echo") {
        const echoArgs = prev
          .slice(prevCmdIdx + 1)
          .filter((a) => a !== "-n" && a !== "-e");
        pipedStdin = echoArgs.join(" ");
      } else if (prevBin === "printf") {
        const printfTokens = prev.slice(prevCmdIdx + 1);
        const start = printfTokens[0] === "--" ? 1 : 0;
        if (start < printfTokens.length) {
          pipedStdin = formatPrintf(
            printfTokens[start],
            printfTokens.slice(start + 1),
          );
        }
      }
    }

    const commitMutates = sawMutatingBeforeCommit || segMutatesViaRedirect;
    if (segMutatesViaRedirect) {
      sawMutatingBeforeCommit = true;
      hasNonBenign = true;
    }

    commits.push({
      effectiveCwd: currentCwd,
      gitCwd,
      literalPathspecs: gitLiteralPathspecs,
      hasNoVerify,
      all,
      include,
      pathspecs,
      hasPathspecFromFile,
      precededByMutation: commitMutates,
      precedingGitAdds: [...precedingGitAdds],
      amend,
      noEdit,
      messages,
      trailers,
      messageFile,
      heredocStdin: seg.heredocs?.[0] ?? pipedStdin ?? null,
    });
  }

  return { commits, stampWriteFound, hasNonBenign };
}

function resolveCommitMessage(commit, commitRoot) {
  let baseMsg = null;
  if (commit.messages.length > 0) {
    baseMsg = commit.messages.join("\n\n");
  } else if (commit.messageFile !== null) {
    if (commit.messageFile === "-") {
      baseMsg = commit.heredocStdin;
    } else {
      try {
        const dir = commit.gitCwd
          ? resolve(commit.effectiveCwd, commit.gitCwd)
          : commit.effectiveCwd;
        const target = resolve(dir, commit.messageFile);
        baseMsg = readFileSync(target, "utf8");
      } catch {
        baseMsg = null;
      }
    }
  } else if (commit.amend && commit.noEdit) {
    try {
      baseMsg = git(commitRoot, ["log", "-1", "--format=%B"]);
    } catch {
      baseMsg = null;
    }
  }

  if (baseMsg === null) return null;
  if (commit.trailers.length === 0) return baseMsg;

  const trimmed = baseMsg.replaceAll("\r\n", "\n").trimEnd();
  const trailerLines = commit.trailers.map((t) => {
    const eq = t.indexOf("=");
    const colon = t.indexOf(":");
    let sep = -1;
    if (eq > 0 && (colon === -1 || eq < colon)) {
      sep = eq;
    } else if (colon > 0) {
      sep = colon;
    }
    if (sep > 0) {
      return `${t.slice(0, sep).trim()}: ${t.slice(sep + 1).trim()}`;
    }
    return t.trim();
  });
  const paragraphs = trimmed.split(/\n[ \t]*\n+/);
  const lastPara = paragraphs[paragraphs.length - 1] ?? "";
  const lastLines = lastPara.split("\n").filter((l) => l.trim().length > 0);
  const lastIsTrailerBlock =
    lastLines.length > 0 &&
    /^[A-Za-z0-9-]+:\s*.*$/.test(lastLines[0]) &&
    lastLines.every(
      (line) => /^[A-Za-z0-9-]+:\s*.*$/.test(line) || /^[ \t]+\S/.test(line),
    );
  return lastIsTrailerBlock
    ? `${trimmed}\n${trailerLines.join("\n")}`
    : `${trimmed}\n\n${trailerLines.join("\n")}`;
}

function hasFinalVerifiedByTrailer(message, expectedTrailer) {
  if (typeof message !== "string") return false;
  const normalized = message.replaceAll("\r\n", "\n");
  const stripped = normalized
    .replace(/^(?:[ \t]*\n)+/, "")
    .replace(/(?:\n[ \t]*)+$/, "");
  if (!stripped.trim()) return false;
  const paragraphs = stripped.split(/\n[ \t]*\n+/);
  const finalParagraph = paragraphs[paragraphs.length - 1];
  const lines = finalParagraph.split("\n").filter((l) => l.trim().length > 0);
  if (lines.length === 0) return false;
  if (!/^[A-Za-z0-9-]+:\s*.*$/.test(lines[0])) return false;
  const allValidTrailers = lines.every(
    (line) => /^[A-Za-z0-9-]+:\s*.*$/.test(line) || /^[ \t]+\S/.test(line),
  );
  if (!allValidTrailers) return false;
  return lines.some((line) => line.trimEnd() === expectedTrailer);
}

function isInteractiveGitAdd(args) {
  for (const arg of args) {
    if (arg === "--") break;
    if (
      arg === "-p" ||
      arg === "--patch" ||
      arg === "-i" ||
      arg === "--interactive" ||
      arg === "-e" ||
      arg === "--edit"
    ) {
      return true;
    }
    if (arg.startsWith("-") && !arg.startsWith("--") && arg.length > 1) {
      if (/[pie]/.test(arg.slice(1))) return true;
    }
  }
  return false;
}

function hasHeadCommit(commitRoot) {
  try {
    git(commitRoot, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
    return true;
  } catch {
    return false;
  }
}

function verifyCommittedTreeMatchesStamp(
  commit,
  commitRoot,
  commitTargetDir,
  expectedFp12,
  expectedProjectedFp12,
) {
  if (
    typeof expectedProjectedFp12 !== "string" ||
    !/^[0-9a-f]{12}$/.test(expectedProjectedFp12)
  ) {
    return `Verification stamp for fp:${expectedFp12} is missing a valid projected tree fingerprint; re-run \`node scripts/verify-check.mjs stamp\`.`;
  }

  if (commit.hasPathspecFromFile) {
    return `git commit --pathspec-from-file cannot be verified against live tree fp:${expectedFp12}; stage verified changes with git add and commit without --pathspec-from-file.`;
  }

  for (const addOp of commit.precedingGitAdds) {
    if (isInteractiveGitAdd(addOp.args)) {
      return "Interactive git add cannot be verified in the same shell call as git commit; stage changes first, verify, then commit.";
    }
  }

  const tmpDir = mkdtempSync(join(tmpdir(), "console-verify-idx-"));
  try {
    const indexPathRaw = git(commitRoot, [
      "rev-parse",
      "--git-path",
      "index",
    ]).replace(/\r?\n$/, "");
    const realIndexPath = resolve(commitRoot, indexPathRaw);
    const objectsPathRaw = git(commitRoot, [
      "rev-parse",
      "--git-path",
      "objects",
    ]).replace(/\r?\n$/, "");
    const realObjectsPath = resolve(commitRoot, objectsPathRaw);

    const tmpIndex = join(tmpDir, "index");
    const tmpObjects = join(tmpDir, "objects");
    mkdirSync(tmpObjects, { recursive: true });

    const realIndexStat = statNoThrow(realIndexPath);
    if (realIndexStat?.isFile()) {
      copyFileSync(realIndexPath, tmpIndex);
      utimesSync(tmpIndex, realIndexStat.atime, realIndexStat.mtime);
    }

    const shadowEnv = {
      GIT_INDEX_FILE: tmpIndex,
      GIT_OBJECT_DIRECTORY: tmpObjects,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: realObjectsPath,
    };

    for (const addOp of commit.precedingGitAdds) {
      const addTargetDir = addOp.gitCwd
        ? resolve(addOp.effectiveCwd, addOp.gitCwd)
        : addOp.effectiveCwd;
      let addRoot = null;
      try {
        addRoot = resolveRepoRoot(addTargetDir);
      } catch {
        addRoot = null;
      }
      if (addRoot !== commitRoot) continue;
      git(
        addTargetDir,
        [
          ...(addOp.literalPathspecs ? ["--literal-pathspecs"] : []),
          "add",
          ...addOp.args,
        ],
        { env: shadowEnv },
      );
    }

    if (commit.pathspecs.length > 0) {
      if (commit.all) {
        return `git commit -a with explicit pathspecs cannot be verified against fp:${expectedFp12}.`;
      }
      const headExists = hasHeadCommit(commitRoot);
      const literalFlags = commit.literalPathspecs
        ? ["--literal-pathspecs"]
        : [];
      const matchedRaw = git(
        commitTargetDir,
        [
          ...literalFlags,
          "ls-files",
          "-z",
          "--full-name",
          ...(!commit.include && headExists ? ["--with-tree=HEAD"] : []),
          "--error-unmatch",
          "--",
          ...commit.pathspecs,
        ],
        { env: shadowEnv },
      );
      const matchedSet = new Set();
      for (const p of matchedRaw.split("\0")) {
        if (p) matchedSet.add(p.replaceAll("\\", "/"));
      }
      const matchedPaths = [...matchedSet];

      if (!commit.include) {
        rmSync(tmpIndex, { force: true });
        if (headExists) {
          git(commitRoot, ["read-tree", "HEAD"], { env: shadowEnv });
        }
      }
      if (matchedPaths.length > 0) {
        git(
          commitRoot,
          ["--literal-pathspecs", "add", "-A", "--", ...matchedPaths],
          { env: shadowEnv },
        );
      }
    } else if (commit.all) {
      git(commitRoot, ["add", "-u"], { env: shadowEnv });
    }

    const indexFp12 = computeIndexFingerprint(commitRoot, tmpIndex, shadowEnv);
    const liveFp12 = verifyCheck.computeTreeFingerprint(commitRoot);
    if (liveFp12 !== expectedFp12) {
      return `Working tree changed during pre-commit check (expected fp:${expectedFp12}, live fp:${liveFp12}); re-verify and re-stamp before committing.`;
    }
    if (indexFp12 !== expectedProjectedFp12) {
      return `Committed tree (fp:${indexFp12}) differs from verified working tree (fp:${expectedFp12}, staged target fp:${expectedProjectedFp12}) due to unstaged edits, stale index, or untracked non-ignored files. Stage all verified changes before committing.`;
    }
    return null;
  } catch (error) {
    return `Could not verify staged commit tree against fp:${expectedFp12} (${error.message}). Stage all verified changes and retry.`;
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

function extractShellCommandInput(host, toolName, toolArgs) {
  if (!toolArgs || typeof toolArgs !== "object") return null;
  if (host === "antigravity") {
    if (typeof toolArgs.CommandLine === "string") return toolArgs.CommandLine;
    if (typeof toolArgs.command === "string" || Array.isArray(toolArgs.command))
      return toolArgs.command;
    if (typeof toolArgs.cmd === "string") return toolArgs.cmd;
    return null;
  }
  if (toolName === "Bash" || toolName === "PowerShell") {
    if (typeof toolArgs.command === "string" || Array.isArray(toolArgs.command))
      return toolArgs.command;
  }
  if (typeof toolArgs.command === "string" || Array.isArray(toolArgs.command)) {
    return toolArgs.command;
  }
  if (typeof toolArgs.cmd === "string") return toolArgs.cmd;
  return null;
}

function main() {
  const host = process.argv[2];
  if (!HOSTS.has(host)) {
    console.error(
      "Usage: node .harness/hooks/pre-tool-gate.mjs <claude|codex|antigravity>",
    );
    process.exitCode = 1;
    return;
  }

  let event;
  try {
    const raw = readFileSync(0, "utf8");
    event = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    respondDeny(host, "pre-tool-gate could not parse hook event JSON.");
    return;
  }

  const toolName =
    host === "antigravity"
      ? (event.toolCall?.name ?? event.tool_name ?? "")
      : (event.tool_name ?? "");
  const toolArgs =
    host === "antigravity"
      ? (event.toolCall?.args ?? event.tool_input ?? {})
      : (event.tool_input ?? {});
  const eventCwd =
    typeof event.cwd === "string" && event.cwd.trim()
      ? event.cwd
      : process.cwd();
  const sid = event.session_id ?? event.conversationId ?? "default";

  let root;
  try {
    root = resolveRepoRoot(eventCwd);
  } catch {
    try {
      root = resolveRepoRoot(dirname(fileURLToPath(import.meta.url)));
    } catch {
      respondAllow(host);
      return;
    }
  }

  if (FILE_WRITE_TOOLS.has(toolName)) {
    const targets = collectToolFilePaths(toolName, toolArgs);
    if (targets.some((p) => isStampPath(p, root, eventCwd))) {
      const reason =
        "Direct edits to .verify/.verify-stamp.json are forbidden. Run `node scripts/verify-check.mjs stamp` instead.";
      appendGateLog(root, host, "always", "pre-tool-gate", sid, reason);
      respondDeny(host, reason);
      return;
    }
  }

  const commandInput = extractShellCommandInput(host, toolName, toolArgs);
  if (commandInput === null) {
    respondAllow(host);
    return;
  }

  const segments = Array.isArray(commandInput)
    ? [
        {
          tokens: commandInput.map(String),
          heredocs: [],
          redirects: [],
          nestedCommands: [],
          op: null,
        },
      ]
    : parseShellSegments(commandInput);

  const { commits, stampWriteFound } = inspectSegments(
    segments,
    eventCwd,
    root,
  );

  if (stampWriteFound) {
    const reason =
      "Shell writes targeting .verify/.verify-stamp.json are forbidden. Run `node scripts/verify-check.mjs stamp` instead.";
    appendGateLog(root, host, "always", "pre-tool-gate", sid, reason);
    respondDeny(host, reason);
    return;
  }

  const mode = readGateMode(root);
  if (mode === "off") {
    respondAllow(host);
    return;
  }

  if (commits.length === 0) {
    respondAllow(host);
    return;
  }

  const violations = [];
  for (const commit of commits) {
    let commitRoot = root;
    const commitTargetDir = commit.gitCwd
      ? resolve(commit.effectiveCwd, commit.gitCwd)
      : commit.effectiveCwd;
    try {
      commitRoot = resolveRepoRoot(commitTargetDir);
    } catch {
      commitRoot = root;
    }

    if (commit.hasNoVerify) {
      violations.push("git commit `--no-verify` / `-n` is forbidden.");
    }

    const status = verifyStatus(commitRoot);
    if (!status.ok || status.verdict !== "PASS") {
      const detail =
        status.reasons.length > 0
          ? status.reasons.join("; ")
          : `verdict is ${status.verdict ?? "missing"} (PASS required)`;
      violations.push(
        `Verification stamp is not PASS for live tree fp:${status.fp12} (${detail}). Run the verify skill and \`node scripts/verify-check.mjs stamp\`.`,
      );
      continue;
    }

    if (commit.precededByMutation) {
      violations.push(
        "Do not mutate files in the same shell call as git commit; run verify after edits, then stage and commit.",
      );
      continue;
    }

    const treeMismatch = verifyCommittedTreeMatchesStamp(
      commit,
      commitRoot,
      commitTargetDir,
      status.fp12,
      status.projectedFp12,
    );
    if (treeMismatch) {
      violations.push(treeMismatch);
    }

    const expectedTrailer = `Verified-by: ${status.verifiedBy}`;
    const message = resolveCommitMessage(commit, commitRoot);
    if (!hasFinalVerifiedByTrailer(message, expectedTrailer)) {
      violations.push(
        `Commit message must end with final trailer line \`${expectedTrailer}\`.`,
      );
    }
  }

  if (violations.length === 0) {
    respondAllow(host);
    return;
  }

  const summary = violations.join(" ");
  appendGateLog(root, host, mode, "pre-tool-gate", sid, summary);

  if (mode === "observe") {
    respondAllow(host);
    return;
  }

  respondDeny(host, summary);
}

main();
