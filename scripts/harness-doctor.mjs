// Runs before package installation. Only Git and the repository's Node runtime are required.
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import {
  dirname,
  isAbsolute,
  join,
  posix,
  relative,
  resolve,
  sep,
} from "node:path";
import { isDeepStrictEqual } from "node:util";

const hosts = ["claude", "codex", "antigravity"];
const cli = "node scripts/harness-doctor.mjs";
const registries = {
  claude: ".claude/settings.json",
  codex: ".codex/hooks.json",
  antigravity: ".agents/hooks.json",
};
const registriesFor = {
  claude: [".claude/rules", ".claude/agents", ".claude/skills"],
  codex: [".codex/agents", ".agents/skills"],
  antigravity: [".agents/rules", ".agents/agents", ".agents/skills"],
};
const requiredSkills = ["review", "verify"];
const restrictedRoles = ["issue-triage", "reviewer"];
const antigravityGroupedEvents = new Set(["PreToolUse", "PostToolUse"]);

function git(cwd, args) {
  const env = { ...process.env };
  // Git also runs our CLI from aliases and worktrees. The invoking checkout's
  // index and object directory may be different from those of this cwd.
  for (const key of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_COMMON_DIR",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_PREFIX",
  ])
    delete env[key];
  return execFileSync("git", args, {
    cwd,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

const stat = (file) => lstatSync(file, { throwIfNoEntry: false });
const object = (v) =>
  v !== null &&
  typeof v === "object" &&
  !Array.isArray(v) &&
  !JSON.isRawJSON(v);
const codexEvents = [
  "PreToolUse",
  "PermissionRequest",
  "PostToolUse",
  "PreCompact",
  "PostCompact",
  "SessionStart",
  "SessionEnd",
  "UserPromptSubmit",
  "SubagentStart",
  "SubagentStop",
  "Stop",
  "Interrupt",
];
const duplicateKeys = new WeakMap();
// codex-rs/config/src/hook_config.rs specifies these tagged records and their field order.
const codexHandlerFields = {
  command: [
    "type",
    "command",
    "commandWindows",
    "timeout",
    "async",
    "statusMessage",
    "additionalContextLimit",
  ],
  mcp_tool: ["type", "server", "tool", "input", "timeout", "statusMessage"],
  prompt: ["type"],
  agent: ["type"],
};
function requireThat(valid, message) {
  if (!valid) throw new Error(message);
}
function inside(root, key) {
  let path = root;
  for (const part of key.split("/")) {
    requireThat(
      part && part !== "." && part !== ".." && !/[\\:\0]/.test(part),
      "Invalid repository path " + key,
    );
    path = join(path, part);
    requireThat(!stat(path)?.isSymbolicLink(), "Linked harness path " + key);
  }
  return path;
}
function read(root, key) {
  const path = inside(root, key);
  requireThat(
    stat(path)?.isFile(),
    key + " is missing or is not a regular file.",
  );
  return readFileSync(path);
}
function parseCodexJson(text) {
  // JSON.parse normally drops earlier members with the same decoded name.
  // Number just the member names so the built-in parser still validates, decodes
  // strings, and supplies the original numeric tokens for sync and trust hashing.
  let index = 0;
  const numbered = text.replace(
    /"(?:[^"\\]|\\[\s\S])*"(\s*:)?/g,
    (literal, colon) =>
      colon ? '"' + index++ + " " + literal.slice(1) : literal,
  );
  return JSON.parse(numbered, (_key, value, context) => {
    if (typeof value === "number") return JSON.rawJSON(context.source);
    if (!object(value)) return value;
    const entries = Object.entries(value).map(([key, child]) => [
      key.slice(key.indexOf(" ") + 1),
      child,
    ]);
    const result = Object.fromEntries(entries);
    if (Object.keys(result).length !== entries.length) {
      const seen = new Set(),
        repeats = new Set();
      for (const [name] of entries) {
        if (seen.has(name)) repeats.add(name);
        seen.add(name);
      }
      duplicateKeys.set(result, repeats);
    }
    return result;
  });
}
function json(bytes, key) {
  let result;
  const codex = key === registries.codex || key === ".harness/hooks/codex.json";
  try {
    result = codex
      ? parseCodexJson(
          Buffer.isBuffer(bytes)
            ? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
                bytes,
              )
            : bytes,
        )
      : JSON.parse(bytes.toString());
  } catch {
    // Node may include private settings in a syntax error's source excerpt.
    throw new Error(key + " contains invalid JSON.");
  }
  requireThat(object(result), key + " must be a JSON object.");
  if (codex) checkCodexRegistry(result, key);
  return result;
}
function fields(value, keys, label) {
  requireThat(
    object(value) &&
      isDeepStrictEqual(Object.keys(value).sort(), [...keys].sort()),
    label + " must declare exactly " + keys.join(", "),
  );
}
function list(root, directory) {
  const path = inside(root, directory);
  if (!stat(path)) return [];
  requireThat(stat(path).isDirectory(), directory + " must be a directory.");
  return readdirSync(path).sort();
}
function* files(root, directory) {
  for (const name of list(root, directory)) {
    const key = directory + "/" + name;
    const entry = stat(inside(root, key));
    if (entry.isDirectory()) yield* files(root, key);
    else {
      requireThat(entry.isFile(), key + " must be a regular file.");
      yield key;
    }
  }
}
function catalog(root) {
  const manifest = json(
    read(root, ".harness/manifest.json"),
    ".harness/manifest.json",
  );
  fields(manifest, ["skills", "rules", "agents"], ".harness/manifest.json");
  for (const kind of ["skills", "rules", "agents"]) {
    requireThat(
      Array.isArray(manifest[kind]) && manifest[kind].length,
      ".harness/manifest.json needs " + kind,
    );
    const names = manifest[kind].map((item) =>
      kind === "skills" ? item : item?.name,
    );
    requireThat(
      names.every(
        (n) => typeof n === "string" && /^[a-z0-9][a-z0-9-]*$/.test(n),
      ),
      "Invalid name in .harness/manifest.json " + kind,
    );
    const expected = names
      .map((n) => (kind === "skills" ? n : n + ".md"))
      .sort();
    requireThat(
      isDeepStrictEqual(expected, list(root, ".harness/" + kind)),
      ".harness/" +
        kind +
        " entries disagree with .harness/manifest.json: expected " +
        expected.join(", "),
    );
  }
  requireThat(
    requiredSkills.every((name) => manifest.skills.includes(name)),
    ".harness/manifest.json must register " +
      requiredSkills.join(" and ") +
      ".",
  );
  requireThat(
    restrictedRoles.every((name) =>
      manifest.agents.some((role) => role.name === name),
    ),
    ".harness/manifest.json must register issue-triage and reviewer.",
  );
  for (const role of manifest.agents) {
    fields(
      role,
      ["name", "description", "claudeTools", "antigravityTools"],
      ".harness/manifest.json agent " + role.name,
    );
    requireThat(
      typeof role.description === "string" && role.description.trim(),
      "Missing description for " + role.name,
    );
    requireThat(
      isDeepStrictEqual(role.claudeTools, ["Read", "Grep", "Glob"]) &&
        isDeepStrictEqual(role.antigravityTools, ["read_file"]),
      ".harness/manifest.json " +
        role.name +
        " requires file-read/search-only capabilities.",
    );
  }
  for (const rule of manifest.rules) {
    fields(rule, ["name", "paths"], ".harness/manifest.json rule " + rule.name);
    requireThat(
      Array.isArray(rule.paths) &&
        rule.paths.length &&
        rule.paths.every(
          (p) =>
            typeof p === "string" &&
            /^[\w./*?-]+$/.test(p) &&
            !p.startsWith("/") &&
            !p.split("/").some((s) => !s || s === ".." || s === "."),
        ),
      "Invalid repository-relative glob for .harness/rules/" +
        rule.name +
        ".md",
    );
  }
  return manifest;
}

function verifyConfig(root) {
  requireThat(
    isDeepStrictEqual(list(root, ".harness/verify"), [
      "checks.json",
      "gate.json",
    ]),
    ".harness/verify must contain only checks.json and gate.json.",
  );
  const gateKey = ".harness/verify/gate.json";
  const gate = json(read(root, gateKey), gateKey);
  fields(gate, ["mode"], gateKey);
  requireThat(
    ["enforce", "observe", "off"].includes(gate.mode),
    gateKey + " mode must be enforce, observe or off.",
  );
  const checksKey = ".harness/verify/checks.json";
  const checksDoc = json(read(root, checksKey), checksKey);
  fields(checksDoc, ["checks"], checksKey);
  requireThat(
    Array.isArray(checksDoc.checks) && checksDoc.checks.length > 0,
    checksKey + " must declare a nonempty checks array.",
  );
  const seen = new Set();
  for (const entry of checksDoc.checks) {
    fields(entry, ["id", "when", "check", "why"], checksKey + " entry");
    requireThat(
      typeof entry.id === "string" && /^[a-z0-9][a-z0-9-]*$/.test(entry.id),
      "Invalid check id in " + checksKey + ": " + entry.id,
    );
    requireThat(
      !seen.has(entry.id),
      "Duplicate check id in " + checksKey + ": " + entry.id,
    );
    seen.add(entry.id);
    requireThat(
      Array.isArray(entry.when) &&
        entry.when.length > 0 &&
        entry.when.every(
          (p) =>
            typeof p === "string" &&
            (p === "*" ||
              (/^[\w./*?()-]+$/.test(p) &&
                !p.startsWith("/") &&
                !p.split("/").some((s) => !s || s === ".." || s === "."))),
        ),
      "Invalid repository-relative glob in " + checksKey + " for " + entry.id,
    );
    for (const field of ["check", "why"])
      requireThat(
        typeof entry[field] === "string" && entry[field].trim(),
        checksKey + " " + entry.id + " needs " + field,
      );
  }
}

function verifyLinks(root, key, text) {
  for (const match of text.matchAll(
    /\[[^\]\n]*\]\((?:<([^>\n]+)>|([^)\s]+))\)/g,
  )) {
    const target = (match[1] ?? match[2]).split("#")[0];
    if (!target || /^[a-z][\w+-]*:/i.test(target)) continue;
    const rel = posix
      .normalize(posix.join(posix.dirname(key), target))
      .replace(/\/$/, "");
    requireThat(
      stat(inside(root, rel)),
      key + " links to a missing path: " + target,
    );
  }
}
function body(root, key) {
  const text = read(root, key).toString().replaceAll("\r\n", "\n");
  requireThat(text.trim(), key + " is empty.");
  verifyLinks(root, key, text);
  return text;
}
function guide(root, index) {
  const text = body(root, "AGENTS.md");
  const lines = text.endsWith("\n")
    ? text.split("\n").length - 1
    : text.split("\n").length;
  requireThat(
    lines <= 200,
    "AGENTS.md has " + lines + " physical lines (maximum 200).",
  );
  for (const marker of [
    "<!-- BEGIN:nextjs-agent-rules -->",
    "<!-- END:nextjs-agent-rules -->",
  ]) {
    requireThat(
      text.split(marker).length === 2,
      "AGENTS.md requires exactly one " + marker,
    );
  }
  requireThat(
    /<!-- BEGIN:nextjs-agent-rules -->[\s\S]*?node_modules\/next\/dist\/docs\/[\s\S]*?<!-- END:nextjs-agent-rules -->/.test(
      text,
    ),
    "AGENTS.md must retain the Next.js instructions inside their managed block.",
  );
  requireThat(
    text.includes(cli + " check") &&
      text.includes(cli + " rules") &&
      text.includes("SessionStart"),
    "AGENTS.md must direct sessions to the doctor receipt, check and path rules.",
  );
  requireThat(
    text.includes("## Done means proven") &&
      text.includes("verify") &&
      text.includes(".verify/evidence.md") &&
      text.includes("Verified-by:"),
    "AGENTS.md must include ## Done means proven with verify, .verify/evidence.md and Verified-by: guidance.",
  );
  const gitignore = read(root, ".gitignore")
    .toString()
    .replaceAll("\r\n", "\n")
    .split("\n")
    .map((line) => line.trim());
  requireThat(
    gitignore.includes("/.verify/"),
    ".gitignore must ignore /.verify/.",
  );
  for (const key of [
    "CLAUDE.md",
    ".claude/CLAUDE.md",
    ".claude/AGENTS.md",
    "AGENTS.override.md",
    "GEMINI.md",
    ".agents/GEMINI.md",
    ".agents/AGENTS.md",
  ]) {
    requireThat(
      !stat(inside(root, key)),
      key + " shadows or duplicates AGENTS.md.",
    );
  }
  requireThat(
    !index.has("CLAUDE.local.md"),
    "CLAUDE.local.md must stay personal and untracked.",
  );
}

function indexModes(root, selected) {
  const rows = git(root, [
    "ls-files",
    "--stage",
    "-z",
    "--",
    ".harness/skills",
    ...new Set(
      selected.flatMap((host) =>
        registriesFor[host].filter((dir) => dir.endsWith("/skills")),
      ),
    ),
    "CLAUDE.local.md",
  ]);
  const modes = new Map();
  for (const row of rows.split("\0").filter(Boolean)) {
    const tab = row.indexOf("\t");
    const key = row.slice(tab + 1);
    const [mode, , stage] = row.slice(0, tab).split(" ");
    if (key !== "CLAUDE.local.md") {
      requireThat(
        mode === "100644" || mode === "100755",
        key + " has Git mode " + mode + ". Track a regular skill file.",
      );
      requireThat(stage === "0", key + " has unresolved Git index entries.");
    }
    modes.set(key, mode);
  }
  return modes;
}
function executable(root, key, index) {
  return process.platform === "win32"
    ? index.get(key) === "100755"
    : Boolean(stat(inside(root, key)).mode & 0o111);
}
const bytes = (text) => Buffer.from(text);
function expected(root, manifest, selected, index) {
  const outputs = new Map();
  const add = (key, data, mode = false) =>
    outputs.set(key, {
      data: Buffer.isBuffer(data) ? data : bytes(data),
      mode,
    });
  const q = JSON.stringify;
  for (const name of manifest.skills) {
    const prefix = ".harness/skills/" + name + "/";
    const source = body(root, prefix + "SKILL.md");
    const front = /^---\n([\s\S]+?)\n---\n/.exec(source)?.[1] ?? "";
    const metadata = front.split("\n");
    requireThat(
      metadata.length === 2 &&
        metadata.includes("name: " + name) &&
        metadata.some((s) => /^description: \S/.test(s)),
      prefix +
        "SKILL.md must declare its name and description without client-specific model or effort overrides.",
    );
    for (const key of files(root, prefix.slice(0, -1))) {
      const content = read(root, key);
      const mode = executable(root, key, index);
      const suffix = key.slice(".harness/".length);
      if (selected.includes("claude")) add(".claude/" + suffix, content, mode);
      if (selected.includes("codex") || selected.includes("antigravity"))
        add(".agents/" + suffix, content, mode);
    }
  }
  for (const { name, paths } of manifest.rules) {
    const text = body(root, ".harness/rules/" + name + ".md");
    if (selected.includes("claude"))
      add(
        ".claude/rules/" + name + ".md",
        "---\npaths:\n" +
          paths.map((p) => "  - " + q(p)).join("\n") +
          "\n---\n\n" +
          text,
      );
    if (selected.includes("antigravity"))
      add(
        ".agents/rules/" + name + ".md",
        "---\ntrigger: glob\nglobs: " + q(paths.join(",")) + "\n---\n\n" + text,
      );
  }
  for (const {
    name,
    description,
    claudeTools,
    antigravityTools,
  } of manifest.agents) {
    const text = body(root, ".harness/agents/" + name + ".md");
    requireThat(
      !text.startsWith("---\n"),
      ".harness/agents/" + name + ".md must contain only the role body.",
    );
    const header =
      "---\nname: " + name + "\ndescription: " + q(description) + "\n";
    if (selected.includes("claude"))
      add(
        ".claude/agents/" + name + ".md",
        header +
          "tools: " +
          claudeTools.join(", ") +
          "\nmodel: inherit\n---\n\n" +
          text,
      );
    if (selected.includes("antigravity"))
      add(
        ".agents/agents/" + name + ".md",
        header +
          "tools: " +
          q(antigravityTools) +
          "\nmainAgent: false\nsubagent: true\nmodel: inherit\n---\n\n" +
          text,
      );
    if (selected.includes("codex"))
      add(
        ".codex/agents/" + name + ".toml",
        "name = " +
          q(name) +
          "\ndescription = " +
          q(description) +
          "\ndeveloper_instructions = " +
          q(text) +
          "\n\n[features]\nshell_tool = false\napps = false\nplugins = false\nrequest_permissions_tool = false\n",
      );
  }
  return outputs;
}

function hookCommand(task, alias) {
  return (
    'git -c "alias.console-' + alias + "=!node " + task + '" console-' + alias
  );
}
// A group or handler can only occupy one slot in the registered event. Missing
// registrations are generated again, while extra copies and custom fields survive.
function registeredSubset(actual, registered, matches) {
  const remaining = [...registered];
  return actual.every((entry) => {
    const index = remaining.findIndex((candidate) => matches(entry, candidate));
    if (index < 0) return false;
    remaining.splice(index, 1);
    return true;
  });
}
function checkHookEvents(events, policy, key) {
  requireThat(object(events), key + " has malformed hook events.");
  for (const [event, groups] of Object.entries(events)) {
    const known = policy[event];
    const message =
      key +
      " contains an unregistered " +
      event +
      " group, handler or field. Review it before syncing.";
    requireThat(Object.hasOwn(policy, event), message);
    if (!Array.isArray(known)) {
      requireThat(isDeepStrictEqual(groups, known), message);
      continue;
    }
    requireThat(
      Array.isArray(groups),
      key + " has malformed " + event + " hooks.",
    );
    requireThat(
      registeredSubset(groups, known, (entry, target) => {
        if (isDeepStrictEqual(entry, target)) return true;
        if (
          key === registries.antigravity &&
          !antigravityGroupedEvents.has(event)
        )
          return false;
        const codex = key === registries.codex && codexEvents.includes(event);
        const at = key + " " + event;
        const group = codex
          ? codexRecord(entry, ["matcher", "hooks"], at)
          : entry;
        const candidate = codex
          ? codexRecord(target, ["matcher", "hooks"], at)
          : target;
        if (!object(group) || !object(candidate)) return false;
        const empty = key === registries.codex ? [] : undefined;
        const { hooks = empty, ...metadata } = group;
        const { hooks: registered = empty, ...expected } = candidate;
        if (!Array.isArray(hooks) || !Array.isArray(registered)) return false;
        // Only a sole registered group with an existing string matcher can
        // unambiguously own matcher drift (including an older project matcher).
        if (
          known.length === 1 &&
          typeof expected.matcher === "string" &&
          typeof metadata.matcher === "string"
        )
          metadata.matcher = expected.matcher;
        return (
          isDeepStrictEqual(metadata, expected) &&
          registeredSubset(
            hooks,
            registered,
            codex
              ? (left, right) =>
                  isDeepStrictEqual(
                    codexHandler(left, at),
                    codexHandler(right, at),
                  )
              : isDeepStrictEqual,
          )
        );
      }),
      message,
    );
  }
}
function trackedClaudeSettings(root, key) {
  const staged = git(root, ["ls-files", "--stage", "--", key]).trimEnd();
  if (staged) {
    const entry = /^100(?:644|755) ([a-f0-9]+) 0\t[^\n]+$/.exec(staged);
    requireThat(
      entry,
      key + " has no regular, resolved entry in this worktree's Git index.",
    );
    return git(root, ["cat-file", "blob", entry[1]]);
  }
  // A staged deletion removes the index entry. Recover the committed settings
  // of this worktree without staging the replacement. An unborn HEAD has no deletions.
  const deleted = git(root, [
    "diff",
    "--cached",
    "--no-renames",
    "--diff-filter=D",
    "--name-only",
    "--",
    key,
  ]);
  if (!deleted.trim()) return undefined;
  const tree = git(root, ["ls-tree", "HEAD", "--", key]).trimEnd();
  const entry = /^100(?:644|755) blob ([a-f0-9]+)\t[^\n]+$/.exec(tree);
  requireThat(entry, key + " has no regular entry in this worktree's HEAD.");
  return git(root, ["cat-file", "blob", entry[1]]);
}

function uniqueFields(value, known, at) {
  const repeated = duplicateKeys.get(value);
  if (!repeated) return;
  for (const field of known)
    requireThat(
      !repeated.has(field),
      at + " repeats the native field " + field + ".",
    );
}

function codexRecord(raw, fields, at) {
  if (Array.isArray(raw)) {
    requireThat(
      raw.length <= fields.length,
      at + " has too many positional fields.",
    );
    return Object.fromEntries(raw.map((value, i) => [fields[i], value]));
  }
  requireThat(object(raw), at + " must be a native hook record.");
  return raw;
}

function codexHandler(raw, at) {
  const type = Array.isArray(raw) ? raw[0] : raw?.type;
  requireThat(
    typeof type === "string" && Object.hasOwn(codexHandlerFields, type),
    at + ".type must be command, mcp_tool, prompt or agent.",
  );
  const fields = codexHandlerFields[type];
  const handler = codexRecord(raw, fields, at);
  uniqueFields(handler, fields, at);
  if (type === "command") uniqueFields(handler, ["command_windows"], at);
  return handler;
}

function checkHookInteger(handler, key, retained, at) {
  const value = handler[key];
  if (value == null) return;
  const token = JSON.isRawJSON(value) ? value.rawJSON : "";
  const number = /^\d{1,20}$/.test(token) ? BigInt(token) : -1n;
  requireThat(
    number >= 0n && number <= 0xffffffffffffffffn,
    at + "." + key + " must be an unsigned 64-bit integer or null.",
  );
  // The native hook identity is serialized as TOML after event-specific normalization.
  requireThat(
    !retained || number <= 0x7fffffffffffffffn,
    at +
      "." +
      key +
      " exceeds the signed integer range of the Codex hook trust record.",
  );
}

function tomlInput(value) {
  if (value === null) return false;
  if (JSON.isRawJSON(value)) {
    return Number.isFinite(Number(value.rawJSON));
  }
  return typeof value !== "object" || Object.values(value).every(tomlInput);
}

function checkCodexHandler(raw, event, at) {
  const handler = codexHandler(raw, at);
  // Codex accepts these unit variants and skips them during discovery.
  if (handler.type === "prompt" || handler.type === "agent") return;
  requireThat(
    handler.statusMessage == null || typeof handler.statusMessage === "string",
    at + ".statusMessage must be a string or null.",
  );
  if (handler.type === "mcp_tool") {
    for (const key of ["server", "tool"])
      requireThat(
        typeof handler[key] === "string",
        at + "." + key + " must be a string.",
      );
    if (Object.hasOwn(handler, "input"))
      requireThat(
        object(handler.input) && tomlInput(handler.input),
        at +
          ".input must be an object whose values can be represented in TOML.",
      );
    const discovered =
      event !== "SessionEnd" && handler.server.trim() && handler.tool.trim();
    checkHookInteger(handler, "timeout", discovered, at);
    return;
  }
  requireThat(
    typeof handler.command === "string" && handler.command.trim(),
    at + ".command must be a nonempty string.",
  );
  requireThat(
    !Object.hasOwn(handler, "async") || typeof handler.async === "boolean",
    at + ".async must be a boolean.",
  );
  requireThat(
    !(
      Object.hasOwn(handler, "commandWindows") &&
      Object.hasOwn(handler, "command_windows")
    ),
    at + " may use only one of commandWindows and command_windows.",
  );
  const windows = handler.commandWindows ?? handler.command_windows;
  requireThat(
    windows == null || (typeof windows === "string" && windows.trim()),
    at + ".commandWindows must be a nonempty string or null.",
  );
  checkHookInteger(
    handler,
    "timeout",
    event !== "SessionEnd" && event !== "Interrupt",
    at,
  );
  checkHookInteger(
    handler,
    "additionalContextLimit",
    [
      "PreToolUse",
      "PostToolUse",
      "SessionStart",
      "UserPromptSubmit",
      "SubagentStart",
    ].includes(event),
    at,
  );
}

function checkCodexRegistry(registry, path) {
  uniqueFields(registry, ["description", "hooks"], path);
  requireThat(
    registry.description == null || typeof registry.description === "string",
    path + ".description must be a string or null.",
  );
  if (!Object.hasOwn(registry, "hooks")) return;
  requireThat(object(registry.hooks), path + ".hooks must be an event table.");
  uniqueFields(registry.hooks, codexEvents, path + ".hooks");
  // Unknown events are ignored as a whole, including their payload.
  for (const event of codexEvents) {
    if (!Object.hasOwn(registry.hooks, event)) continue;
    const groups = registry.hooks[event];
    requireThat(
      Array.isArray(groups),
      path + " requires an array of native hook groups for " + event + ".",
    );
    for (const [i, raw] of groups.entries()) {
      const at = path + " " + event + "[" + i + "]";
      const group = codexRecord(raw, ["matcher", "hooks"], at);
      uniqueFields(group, ["matcher", "hooks"], at);
      requireThat(
        group.matcher == null || typeof group.matcher === "string",
        at + ".matcher must be a string or null.",
      );
      if (!Object.hasOwn(group, "hooks")) continue;
      requireThat(
        Array.isArray(group.hooks),
        at + ".hooks must be an array of native handlers.",
      );
      for (const [j, handler] of group.hooks.entries())
        checkCodexHandler(handler, event, at + ".hooks[" + j + "]");
    }
  }
}

function checkRequiredCodexHandler(
  groups,
  event,
  matcher,
  command,
  source,
  purpose,
) {
  const matches = [];
  const at = source + " " + event;
  for (const raw of groups ?? []) {
    const group = codexRecord(raw, ["matcher", "hooks"], at);
    for (const entry of group.hooks ?? []) {
      const handler = codexHandler(entry, at);
      if (
        handler.type === "command" &&
        [
          handler.command,
          handler.commandWindows,
          handler.command_windows,
        ].includes(command)
      )
        matches.push({ matcher: group.matcher, handler });
    }
  }
  requireThat(
    matches.length === 1 &&
      (matcher === null
        ? matches[0].matcher == null
        : matches[0].matcher === matcher) &&
      matches[0].handler.command === command,
    source + " must register " + purpose + " exactly once in " + event + ".",
  );
  const { handler } = matches[0];
  requireThat(
    handler.async !== true,
    source +
      " must run " +
      event +
      " synchronously. Omit async or set it to false.",
  );
  const windows = handler.commandWindows ?? handler.command_windows;
  requireThat(
    windows == null || windows === handler.command,
    source +
      " must use the registered " +
      event +
      " command on Windows. Omit the override or use a single matching Windows command.",
  );
}
function checkRequiredClaudeHandler(
  groups,
  event,
  matcher,
  command,
  source,
  purpose,
) {
  const matches = [];
  for (const group of groups ?? []) {
    for (const handler of group.hooks ?? []) {
      if (handler.type === "command" && handler.command === command)
        matches.push({ matcher: group.matcher, handler });
    }
  }
  requireThat(
    matches.length === 1 &&
      (matcher === null
        ? matches[0].matcher == null
        : matches[0].matcher === matcher),
    source + " must register " + purpose + " for claude in " + event + ".",
  );
  for (const field of ["async", "asyncRewake"])
    requireThat(
      !Object.hasOwn(matches[0].handler, field) ||
        matches[0].handler[field] === false,
      source +
        " must deliver " +
        event +
        " synchronously. Remove " +
        field +
        ".",
    );
}
function checkRequiredAntigravityFlatHandler(
  entries,
  event,
  command,
  source,
  purpose,
) {
  const matches = (entries ?? []).filter(
    (handler) => handler.type === "command" && handler.command === command,
  );
  requireThat(
    matches.length === 1,
    source + " must register " + purpose + " for antigravity in " + event + ".",
  );
  requireThat(
    !Object.hasOwn(matches[0], "async") || matches[0].async === false,
    source +
      " must run " +
      event +
      " synchronously. Omit async or set it to false.",
  );
}
function checkRequiredAntigravityGroupedHandler(
  groups,
  event,
  matcher,
  command,
  source,
  purpose,
) {
  const matches = [];
  for (const group of groups ?? []) {
    for (const handler of group.hooks ?? []) {
      if (handler.type === "command" && handler.command === command)
        matches.push({ matcher: group.matcher, handler });
    }
  }
  requireThat(
    matches.length === 1 && matches[0].matcher === matcher,
    source + " must register " + purpose + " for antigravity in " + event + ".",
  );
  requireThat(
    !Object.hasOwn(matches[0].handler, "async") ||
      matches[0].handler.async === false,
    source +
      " must run " +
      event +
      " synchronously. Omit async or set it to false.",
  );
}
function registry(root, host) {
  const key = registries[host],
    source = ".harness/hooks/" + host + ".json";
  const native = json(read(root, source), source);
  if (host === "codex") {
    requireThat(
      object(native.hooks) &&
        Object.keys(native).every(
          (key) => key === "hooks" || key === "description",
        ),
      source + " must register hooks and may declare a description.",
    );
  } else if (host === "claude") fields(native, ["hooks"], source);
  for (const [name, events] of host === "codex"
    ? []
    : host === "antigravity"
      ? Object.entries(native)
      : [["hooks", native.hooks]]) {
    requireThat(object(events), source + " must declare a hook event table.");
    if (host === "antigravity" && Object.hasOwn(events, "enabled"))
      requireThat(
        typeof events.enabled === "boolean",
        source + " requires a boolean enabled flag for " + name + ".",
      );
    for (const [event, entries] of Object.entries(events)) {
      // Antigravity registrations also carry lowercase metadata such as enabled.
      if (host === "antigravity" && !/^[A-Z]/.test(event)) continue;
      const grouped =
        host !== "antigravity" || antigravityGroupedEvents.has(event);
      requireThat(
        Array.isArray(entries) &&
          entries.every(
            (entry) =>
              object(entry) &&
              (grouped
                ? Array.isArray(entry.hooks) && entry.hooks.every(object)
                : !Object.hasOwn(entry, "hooks")),
          ),
        source + " requires arrays of native hook handlers for " + event + ".",
      );
    }
  }
  const doctorCommand = hookCommand(
    "scripts/harness-doctor.mjs session-start " + host,
    "doctor",
  );
  const preToolCommand = hookCommand(
    ".harness/hooks/pre-tool-gate.mjs " + host,
    "pre-tool-gate",
  );
  const stopCommand = hookCommand(
    ".harness/hooks/stop-gate.mjs " + host,
    "stop-gate",
  );
  read(root, ".harness/hooks/pre-tool-gate.mjs");
  read(root, ".harness/hooks/stop-gate.mjs");
  read(root, "scripts/verify-check.mjs");
  if (host === "codex") {
    checkRequiredCodexHandler(
      native.hooks.SessionStart,
      "SessionStart",
      "startup|clear|fork",
      doctorCommand,
      source,
      "the new-session doctor",
    );
    checkRequiredCodexHandler(
      native.hooks.PreToolUse,
      "PreToolUse",
      ".*",
      hookCommand(".harness/hooks/codex-readonly.mjs", "readonly"),
      source,
      "the read-only role guard for every tool",
    );
    checkRequiredCodexHandler(
      native.hooks.PreToolUse,
      "PreToolUse",
      ".*",
      preToolCommand,
      source,
      "the pre-tool verification gate for every tool",
    );
    checkRequiredCodexHandler(
      native.hooks.Stop,
      "Stop",
      null,
      stopCommand,
      source,
      "the verification stop gate",
    );
    read(root, ".harness/hooks/codex-readonly.mjs");
  } else if (host === "claude") {
    checkRequiredClaudeHandler(
      native.hooks.SessionStart,
      "SessionStart",
      "startup|clear|fork",
      doctorCommand,
      source,
      "the new-session doctor",
    );
    checkRequiredClaudeHandler(
      native.hooks.PreToolUse,
      "PreToolUse",
      "Bash|Write|Edit|MultiEdit",
      preToolCommand,
      source,
      "the pre-tool verification gate",
    );
    checkRequiredClaudeHandler(
      native.hooks.Stop,
      "Stop",
      null,
      stopCommand,
      source,
      "the verification stop gate",
    );
  } else {
    const plugin = native["harness-doctor"];
    requireThat(
      object(plugin) && plugin.enabled !== false,
      source + " must register and enable harness-doctor for antigravity.",
    );
    checkRequiredAntigravityFlatHandler(
      plugin.SessionStart,
      "SessionStart",
      doctorCommand,
      source,
      "the new-session doctor",
    );
    checkRequiredAntigravityGroupedHandler(
      plugin.PreToolUse,
      "PreToolUse",
      "run_command|write_file|edit_file",
      preToolCommand,
      source,
      "the pre-tool verification gate",
    );
    checkRequiredAntigravityFlatHandler(
      plugin.Stop,
      "Stop",
      stopCommand,
      source,
      "the verification stop gate",
    );
  }
  const path = inside(root, key);
  const previous = stat(path) ? read(root, key) : undefined;
  const baseline =
    previous ??
    (host === "claude" ? trackedClaudeSettings(root, key) : undefined);
  if (baseline === undefined) return { previous, next: native };
  const actual = json(baseline, key);
  if (host === "claude") {
    requireThat(
      actual.disableAllHooks !== true,
      key +
        " sets disableAllHooks to true. Enable project hooks before checking again.",
    );
    for (const setting of [
      "CLAUDE_CODE_SUBAGENT_MODEL",
      "CLAUDE_CODE_WORKFLOW_SUBAGENT_MODEL",
    ]) {
      requireThat(
        !actual.env?.[setting],
        key +
          " forces a subagent model with " +
          setting +
          ". Remove the override from the project settings.",
      );
    }
    // FORCE makes the effective subagent model (possibly set by the user's
    // environment) outrank the registered role's explicit model: inherit.
    requireThat(
      !/^(?:1|true|yes|on)$/i.test(
        actual.env?.CLAUDE_CODE_SUBAGENT_MODEL_FORCE,
      ),
      key +
        " enables CLAUDE_CODE_SUBAGENT_MODEL_FORCE. Remove the child model override.",
    );
    requireThat(
      !/^(?:low|medium|high|xhigh|max)$/i.test(
        actual.env?.CLAUDE_CODE_SUBAGENT_EFFORT,
      ),
      key +
        " sets CLAUDE_CODE_SUBAGENT_EFFORT ahead of the inherited session effort. Remove the child effort override.",
    );
  }
  const managed = host === "claude" ? { hooks: actual.hooks } : actual;
  if (host === "codex")
    for (const field of Object.keys(actual))
      requireThat(
        Object.hasOwn(native, field),
        key +
          " contains an unregistered top-level key " +
          JSON.stringify(field) +
          ". Review it before syncing.",
      );
  try {
    if (host === "antigravity") {
      for (const [name, events] of Object.entries(actual)) {
        requireThat(
          Object.hasOwn(native, name),
          key +
            " contains an unregistered hook " +
            name +
            ". Review it before syncing.",
        );
        checkHookEvents(events, native[name], key);
      }
    } else if (Object.hasOwn(actual, "hooks"))
      checkHookEvents(actual.hooks, native.hooks, key);
  } catch (error) {
    // A maintainer can update policy before generating adapters. Only the
    // exact previous canonical registry authorizes replacing an old handler.
    if (!matchesCommittedPolicy(root, source, managed)) throw error;
  }
  return {
    previous,
    next: host === "claude" ? { ...actual, hooks: native.hooks } : native,
  };
}

function matchesCommittedPolicy(root, source, managed) {
  try {
    const tree = git(root, ["ls-tree", "HEAD", "--", source]);
    const blob = /^100(?:644|755) blob ([a-f0-9]+)\t/.exec(tree)?.[1];
    return (
      !!blob &&
      isDeepStrictEqual(
        managed,
        json(git(root, ["cat-file", "blob", blob]), source),
      )
    );
  } catch {
    // An unborn repository or an unreadable prior policy cannot establish ownership.
    return false;
  }
}
function write(root, key, content, previous, mode) {
  const path = inside(root, key);
  mkdirSync(dirname(path), { recursive: true });
  const observed = stat(path);
  const current = observed ? read(root, key) : undefined;
  requireThat(
    isDeepStrictEqual(current, previous),
    key + " changed during sync. Run check again.",
  );
  const tmp = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(tmp, content, {
      flag: "wx",
      mode: observed ? observed.mode & 0o777 : 0o666,
    });
    if (process.platform !== "win32") {
      const permissions = observed
        ? observed.mode & 0o777
        : stat(tmp).mode & 0o777;
      chmodSync(
        tmp,
        mode
          ? permissions | ((permissions & 0o444) >> 2)
          : permissions & ~0o111,
      );
    }
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}
async function checkCodexConfig(root, agents) {
  // Loading the checked-in parser here also delivers a missing-module error
  // through the startup receipt when the Codex adapter is incomplete.
  const { parse } = await import("./vendor/smol-toml/parse.js");
  const key = ".codex/config.toml";
  if (!stat(inside(root, key))) return;
  const contents = read(root, key);
  let config;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(contents);
    config = parse(text, { integersAsBigInt: "asNeeded" });
  } catch (error) {
    // The upstream error message includes surrounding private configuration.
    const location =
      Number.isInteger(error.line) && Number.isInteger(error.column)
        ? " at line " + error.line + ", column " + error.column
        : "";
    throw new Error(key + " contains invalid TOML" + location + ".");
  }

  const roles = config.agents ?? {};
  // Codex selects an enabled V2 subagent backend before checking the V1 switches.
  const v2 = config.features?.multi_agent_v2;
  if (v2 !== true && v2?.enabled !== true) {
    for (const [setting, value] of [
      ["features.multi_agent", config.features?.multi_agent],
      ["agents.enabled", roles.enabled],
    ]) {
      requireThat(
        value !== false,
        key +
          " disables required subagents with " +
          setting +
          ". Enable the project subagent backend.",
      );
    }
  }
  for (const { name } of agents)
    requireThat(
      !Object.hasOwn(roles, name),
      key +
        " overrides managed role " +
        name +
        " in agents." +
        name +
        ". Edit .harness/agents/" +
        name +
        ".md or .harness/manifest.json instead.",
    );
  for (const field of [
    "model",
    "model_reasoning_effort",
    "default_subagent_model",
    "default_subagent_reasoning_effort",
  ])
    requireThat(
      !Object.hasOwn(roles, field),
      key +
        " overrides model inheritance in agents." +
        field +
        ". Remove the project subagent override.",
    );

  for (const feature of ["hooks", "codex_hooks"])
    requireThat(
      config.features?.[feature] !== false,
      key +
        " disables project hooks with features." +
        feature +
        ". Enable hooks before checking again.",
    );
  for (const [event, groups] of Object.entries(config.hooks ?? {})) {
    if (/^[A-Z]\w*$/.test(event))
      requireThat(
        Array.isArray(groups) && groups.length === 0,
        key +
          " contains an unregistered project hook in hooks." +
          event +
          ". Review it before syncing.",
      );
  }
}
async function inspect(root, selected, sync) {
  const manifest = catalog(root),
    index = indexModes(root, selected);
  verifyConfig(root);
  guide(root, index);
  if (selected.includes("codex")) await checkCodexConfig(root, manifest.agents);
  const outputs = expected(root, manifest, selected, index);
  const conflicts = [],
    changes = [],
    indexChanges = [];
  for (const dir of new Set(selected.flatMap((host) => registriesFor[host]))) {
    for (const file of files(root, dir))
      if (!outputs.has(file))
        conflicts.push(
          file + " is unregistered. Review the file before syncing.",
        );
  }
  for (const host of selected) {
    const { previous, next } = registry(root, host);
    const key = registries[host];
    if (!previous || !isDeepStrictEqual(json(previous, key), next))
      changes.push({
        key,
        previous,
        data: bytes(JSON.stringify(next, null, 2) + "\n"),
        mode: false,
      });
  }
  for (const [key, { data, mode }] of outputs) {
    const path = inside(root, key);
    const previous = stat(path) ? read(root, key) : undefined;
    const modeChanged = previous && executable(root, key, index) !== mode;
    if (!data.equals(previous ?? Buffer.alloc(0)) || !previous || modeChanged)
      changes.push({ key, previous, data, mode });
    if (process.platform === "win32" && (index.get(key) === "100755") !== mode)
      indexChanges.push(
        key + " needs git add --chmod=" + (mode ? "+x" : "-x") + " -- " + key,
      );
  }
  requireThat(!conflicts.length, conflicts.join("\n"));
  if (sync) {
    for (const { key, previous, data, mode } of changes)
      write(root, key, data, previous, mode);
    // Do not stage user files. Windows exposes the executable bit through the index.
    requireThat(!indexChanges.length, indexChanges.join("\n"));
  } else
    requireThat(
      !changes.length && !indexChanges.length,
      changes
        .map(
          (c) =>
            c.key + (c.previous ? " differs from its source." : " is missing."),
        )
        .concat(indexChanges)
        .join("\n"),
    );
}
function parseHost(host) {
  requireThat(hosts.includes(host), "Expected a host: " + hosts.join(", "));
  return host;
}
// Windows may hand the child an 8.3 cwd while Git reports the long spelling.
// Resolve the existing prefix even when the requested file is only planned.
function rulePath(root, input) {
  const full = resolve(process.cwd(), input.replace(/[\\/]/g, sep));
  let parent = full;
  while (!stat(parent) && parent !== dirname(parent)) parent = dirname(parent);
  const path = resolve(realpathSync.native(parent), relative(parent, full));
  const key = relative(root, path).split(sep).join("/");
  requireThat(
    key && key !== ".." && !key.startsWith("../") && !isAbsolute(key),
    "Path outside the worktree: " + input,
  );
  return key;
}
function computeTreeFingerprint(root) {
  const raw = git(root, [
    "ls-files",
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
  ]);
  const unique = new Set();
  for (const entry of raw.split("\0")) {
    if (!entry) continue;
    const posixPath = entry.split("\\").join("/");
    if (posixPath === ".verify" || posixPath.startsWith(".verify/")) continue;
    unique.add(posixPath);
  }
  const sorted = [...unique].sort();
  const overall = createHash("sha256");
  for (const posixPath of sorted) {
    const full = join(root, ...posixPath.split("/"));
    const info = stat(full);
    if (!info) continue;
    let content;
    if (info.isSymbolicLink()) {
      content = readlinkSync(full);
    } else if (info.isFile()) {
      content = readFileSync(full);
    } else {
      continue;
    }
    const digest = createHash("sha256").update(content).digest("hex");
    overall.update(posixPath + "\0" + digest + "\n");
  }
  return overall.digest("hex").slice(0, 12);
}

function initSessionBaseline(root, host) {
  if (process.stdin.isTTY) return;
  let raw = "";
  try {
    raw = readFileSync(0, "utf8");
  } catch {
    return;
  }
  if (!raw.trim()) return;
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return;
  }
  if (!object(payload)) return;
  const sid =
    host === "antigravity"
      ? (payload.conversationId ?? payload.session_id)
      : (payload.session_id ?? payload.conversationId);
  if (typeof sid !== "string" || !sid.trim()) return;
  const safeSid = String(sid)
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .slice(0, 128);
  if (!safeSid) return;
  try {
    const verifyDir = join(root, ".verify");
    const verifyStat = stat(verifyDir);
    if (
      verifyStat &&
      (verifyStat.isSymbolicLink() || !verifyStat.isDirectory())
    )
      return;
    const dir = join(verifyDir, "sessions");
    const dirStat = stat(dir);
    if (dirStat && (dirStat.isSymbolicLink() || !dirStat.isDirectory())) return;
    const sessionPath = join(dir, safeSid + ".json");
    if (stat(sessionPath)) return;
    mkdirSync(dir, { recursive: true });
    const postVerifyStat = stat(verifyDir);
    const postDirStat = stat(dir);
    if (
      !postVerifyStat ||
      postVerifyStat.isSymbolicLink() ||
      !postVerifyStat.isDirectory() ||
      !postDirStat ||
      postDirStat.isSymbolicLink() ||
      !postDirStat.isDirectory()
    )
      return;
    const record = {
      sessionId: sid,
      host,
      baselineFp12: computeTreeFingerprint(root),
      stopAttempts: 0,
      startedAt: new Date().toISOString(),
    };
    writeFileSync(sessionPath, JSON.stringify(record, null, 2) + "\n", {
      flag: "wx",
    });
  } catch {
    // Non-fatal in read-only sandboxes (EROFS/EACCES) or concurrent startup (EEXIST).
  }
}

function receipt(host, message) {
  if (host === "antigravity")
    return { injectSteps: [{ systemMessage: { systemMessage: message } }] };
  return {
    hookSpecificOutput: {
      hookEventName: "SessionStart",
      additionalContext: message,
    },
  };
}
const [command = "check", ...args] = process.argv.slice(2);
let root;
try {
  root = realpathSync.native(
    git(process.cwd(), ["rev-parse", "--show-toplevel"]).replace(
      process.platform === "win32" ? /\r?\n$/ : /\n$/,
      "",
    ),
  );
  if (command === "rules") {
    requireThat(args.length, "rules requires at least one repository path.");
    const paths = args.map((input) => rulePath(root, input));
    for (const rule of catalog(root).rules)
      if (
        rule.paths.some((glob) => paths.some((p) => posix.matchesGlob(p, glob)))
      ) {
        const key = ".harness/rules/" + rule.name + ".md";
        console.log(key + "\n" + body(root, key).trimEnd() + "\n");
      }
  } else {
    let selected = hosts;
    if (command === "session-start" && args.length === 1) {
      selected = [parseHost(args[0])];
      initSessionBaseline(root, args[0]);
    } else if (command === "check" && args.length === 2 && args[0] === "--host")
      selected = [parseHost(args[1])];
    else
      requireThat(
        !args.length && (command === "sync" || command === "check"),
        "Usage: " +
          cli +
          " check [--host HOST] | sync | rules PATH... | session-start HOST",
      );
    await inspect(root, selected, command === "sync");
    let message =
      "harness-doctor: OK (" + selected.join(", ") + "; " + root + ")";
    if (command === "session-start" && args[0] === "claude")
      message +=
        " Read the worktree's AGENTS.md if ancestor or local Claude instructions hid it.";
    console.log(
      command === "session-start"
        ? JSON.stringify(receipt(args[0], message))
        : message,
    );
  }
} catch (error) {
  const message =
    "harness-doctor: FAIL" +
    (root ? " (" + root + ")" : "") +
    "\n" +
    error.message +
    "\nCheck the source, then run " +
    cli +
    " sync and " +
    cli +
    " check.";
  // Startup diagnostics must reach the model using the host's success-channel
  // event envelope. check returns nonzero for the same drift in CI.
  if (
    command === "session-start" &&
    args.length === 1 &&
    hosts.includes(args[0])
  )
    console.log(JSON.stringify(receipt(args[0], message)));
  else {
    console.error(message);
    process.exitCode = 1;
  }
}
