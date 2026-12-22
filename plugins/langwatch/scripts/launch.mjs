#!/usr/bin/env node
// Launcher constants are pinned against the SDK by
// sdks/typescript/src/cli/__tests__/plugin-launcher-contract.unit.test.ts.
import { spawn } from "node:child_process";
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";

// Where the CLI keeps its config, the field it records its own location in,
// and where its session state lives (relative to the config directory).
const CLI_CONFIG = {
  envVar: "LANGWATCH_CLI_CONFIG",
  path: [".langwatch", "config.json"],
  locationField: "cli_location",
  stateDir: ["state", "session-context"],
};

// The CLI command each hook event runs.
const CLI_COMMANDS = {
  "session-context": ["ingest", "hook", "claude-code"],
  "session-guidance": ["ingest", "guidance", "claude-code"],
  "session-end": ["ingest", "hook", "claude-code"],
  "session-attributes": ["ingest", "hook", "claude-code"],
  "tool-context": ["ingest", "hook", "claude-code"],
};

// The Bash command a tool-context hook passes on; every other call ends in the
// launcher, so a Claude Code that ignores the hook's `if` filter pays no CLI start.
const CONTEXT_COMMAND = /\b(?:langwatch|lw)\s+ingest\s+context\b/;

// Executables other tools install so each prompt carries their attributes
// (relative to the config directory, moved by the variable).
const ATTRIBUTE_PROVIDERS = {
  envVar: "LANGWATCH_ATTRIBUTE_PROVIDERS_DIR",
  dir: ["attribute-providers"],
};

// Claude Code exports these into every hook it runs. Another Agent Plugins
// client that discovered the Claude Code hooks does not, and must run nothing.
const CLAUDE_MARKERS = ["CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "CLAUDE_PROJECT_DIR"];

const NOT_INSTALLED =
  "LangWatch: the langwatch CLI is not installed, so this session's repository and branch are not being recorded. Install it with `npm install -g langwatch`, then run `langwatch login`.";

const configPath = () => process.env[CLI_CONFIG.envVar] || join(homedir(), ...CLI_CONFIG.path);

function recordedCli() {
  try {
    const at = JSON.parse(readFileSync(configPath(), "utf8"))[CLI_CONFIG.locationField];
    if (existsSync(at.node) && existsSync(at.entry)) return [at.node, at.entry];
  } catch {
    // No config, no record, or a record that no longer exists: fall through.
  }
  return null;
}

// A PATH lookup means a file that can be run, not a name that happens to be
// there: a directory called `langwatch`, or a file without the execute bit,
// would be picked and then fail to spawn while the real CLI sat further down
// PATH.
function runnable(candidate) {
  try {
    if (!statSync(candidate).isFile()) return false;
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function cliOnPath() {
  const names = process.platform === "win32" ? ["langwatch.cmd", "langwatch"] : ["langwatch"];
  for (const dir of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
    for (const name of names) {
      if (runnable(join(dir, name))) return [join(dir, name)];
    }
  }
  return null;
}

const readStdin = () =>
  new Promise((resolve) => {
    let raw = "";
    const done = () => resolve(raw);
    setTimeout(done, 1_000).unref();
    process.stdin
      .on("data", (chunk) => (raw += chunk))
      .on("end", done)
      .on("error", done);
  });

// One line, once per session, only where Claude Code reads it as context.
async function notifyNotInstalled() {
  let payload = {};
  try {
    payload = JSON.parse(await readStdin());
  } catch {
    // An unreadable payload names no session start, so nothing is said.
  }
  if (payload.hook_event_name !== "SessionStart") return;
  const session = String(payload.session_id ?? process.env.CLAUDE_CODE_SESSION_ID ?? "");
  const stateDir = join(dirname(configPath()), ...CLI_CONFIG.stateDir);
  const marker = join(stateDir, `plugin-cli-missing-${session.replace(/[^\w.-]/g, "_")}.json`);
  if (existsSync(marker)) return;
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(marker, JSON.stringify({ notified_at: new Date().toISOString() }));
  const output = { hookEventName: "SessionStart", additionalContext: NOT_INSTALLED };
  // Claude Code reads this hook's stdout as its answer to the session, and
  // stdout is a pipe, so the write is asynchronous. Wait for it to reach the
  // pipe before main()'s exit can drop it: the marker above is already on
  // disk, so a notice lost here is never said again.
  await new Promise((resolve) =>
    process.stdout.write(`${JSON.stringify({ hookSpecificOutput: output })}\n`, resolve),
  );
}

// Claude Code cancels a plugin's SessionEnd hook after about 1.5 seconds and says so in
// the terminal, so the CLI outlives the launcher here. Only a session that kept no
// transcript needs it: that is how the CLI tells a tool's own run from a conversation.
async function reportSessionEnd(cli, command) {
  const raw = await readStdin();
  let transcript;
  try {
    transcript = JSON.parse(raw).transcript_path;
  } catch {
    return;
  }
  if (!transcript || existsSync(transcript)) return;
  const child = spawn(cli[0], [...cli.slice(1), ...command], {
    stdio: ["pipe", "ignore", "ignore"],
    shell: cli[0].endsWith(".cmd"),
    detached: true,
    windowsHide: true,
  });
  await new Promise((resolve) => {
    child.on("error", resolve);
    child.stdin.on("error", resolve);
    child.stdin.end(raw, resolve);
  });
  child.unref();
}

// The Bash call that just declared the session's context: the CLI records each
// declaration it printed for the thread (main or which subagent) that ran it.
async function reportToolContext(cli, command) {
  const raw = await readStdin();
  let toolCommand;
  try {
    toolCommand = JSON.parse(raw).tool_input?.command;
  } catch {
    return;
  }
  if (typeof toolCommand !== "string" || !CONTEXT_COMMAND.test(toolCommand)) return;
  const child = spawn(cli[0], [...cli.slice(1), ...command], {
    stdio: ["pipe", "ignore", "ignore"],
    shell: cli[0].endsWith(".cmd"),
    windowsHide: true,
  });
  await new Promise((resolve) => {
    child.on("error", resolve).on("close", resolve);
    child.stdin.on("error", () => undefined);
    child.stdin.end(raw);
  });
}

// The namespaces the CLI keeps for itself; a provider named after one is never run.
const RESERVED_NAMESPACES = new Set([
  "langwatch",
  "session",
  "vcs",
  "gen_ai",
  "user",
  "claude_code",
  "codex",
  "otel",
  "service",
  "telemetry",
  "event",
  "prompt",
]);

function hasAttributeProviders() {
  const dir =
    (process.env[ATTRIBUTE_PROVIDERS.envVar] ?? "").trim() ||
    join(dirname(configPath()), ...ATTRIBUTE_PROVIDERS.dir);
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return false;
  }
  // The CLI's own test: an executable regular file named by a namespace.
  return names.some((name) => {
    const namespace = name.replace(/\.[^.]*$/, "");
    if (!/^[a-z][a-z0-9_]*$/.test(namespace) || RESERVED_NAMESPACES.has(namespace)) return false;
    try {
      const file = join(dir, name);
      if (!statSync(file).isFile()) return false;
      accessSync(file, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

async function main() {
  const hook = process.argv[2];
  const command = CLI_COMMANDS[hook];
  if (!command || !CLAUDE_MARKERS.some((name) => (process.env[name] ?? "").trim())) return;
  // Every prompt runs this hook, so with no provider installed it ends here,
  // before the CLI is looked up or started.
  if (hook === "session-attributes" && !hasAttributeProviders()) return;
  // Grok runs Claude Code's plugin hooks with Claude's markers set; its own hook reports.
  if ((process.env.GROK_HOOK_EVENT ?? "").trim()) return;
  const cli = recordedCli() ?? cliOnPath();
  if (!cli) {
    if (hook === "session-context") await notifyNotInstalled();
    return;
  }
  if (hook === "session-end") return reportSessionEnd(cli, command);
  if (hook === "tool-context") return reportToolContext(cli, command);
  const child = spawn(cli[0], [...cli.slice(1), ...command], {
    stdio: "inherit",
    shell: cli[0].endsWith(".cmd"),
  });
  await new Promise((resolve) => child.on("error", resolve).on("close", resolve));
}

// The exit is forced rather than left to the event loop: reading stdin refs
// that handle, and a client that never closes the pipe would otherwise keep
// the hook alive past its answer. Everything written above is drained first.
await main().catch(() => undefined);
process.exit(0);
