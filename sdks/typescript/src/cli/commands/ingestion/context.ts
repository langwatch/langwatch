/**
 * `langwatch ingest context`: the agent declares its repository and branch
 * from inside the checkout, fixing a standing agent whose hooks only ever
 * report its launch directory. Never exits non-zero or throws.
 */

import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";

import {
  defaultClaudeSessionRegistryDir,
  readClaudeSessionName,
} from "@/cli/utils/governance/claude-session-registry";
import type { AncestorProbe } from "@/cli/utils/governance/codex-ancestor-session";
import { defaultCodexSessionsRoot } from "@/cli/utils/governance/codex-rollout-otlp";
import {
  codexSessionIndexPath,
  readCodexThreadNames,
} from "@/cli/utils/governance/codex-session-index";
import { loadConfig } from "@/cli/utils/governance/config";
import { defaultStateDir } from "@/cli/utils/governance/hook-state";
import {
  declarationRefLabel,
  newDeclarationRef,
  type PendingDeclaration,
  takePendingDeclaration,
  writePendingDeclaration,
} from "@/cli/utils/governance/pending-declarations";
import {
  normalizeSessionName,
  parseTraceparent,
  sessionContextFingerprint,
  sessionTitleFromPrompt,
} from "@/cli/utils/governance/session-context";
import { sessionContextAgentFor } from "@/cli/utils/governance/session-context-agents";
import { langwatchFetch } from "@/internal/http/langwatchFetch";

import { type ResolvedSession, resolveSession } from "./context-session.ts";
import { deliverDeclaration } from "./declaration-delivery.ts";
import { endProcessWhenDone } from "./end-process.ts";
import { type GitRunner, readSessionContext, runGitCommand } from "./git-context.ts";
import { type CliTelemetryConfig, postSessionContext, resolveTarget } from "./hook.ts";

export interface ContextCommandOptions {
  /** Declare for this session instead of resolving the live one. */
  sessionId?: string;
  /** The agent the session belongs to. Required with `sessionId`. */
  agent?: string;
  env?: NodeJS.ProcessEnv;
  /** The checkout being declared. Defaults to where the agent ran this. */
  cwd?: string;
  runGit?: GitRunner;
  fetchImpl?: typeof fetch;
  now?: () => number;
  stateDir?: string;
  claudeRegistryDir?: string;
  codexSessionsRoot?: string;
  /** The process the ancestor walk starts from. Defaults to the parent. */
  ancestorStartPid?: number;
  /** The process-tree readings. Defaults to the real `ps` and `lsof`. */
  ancestorProbe?: AncestorProbe;
  readCliConfig?: () => CliTelemetryConfig;
  /** One line to whoever ran the command. Defaults to stdout. */
  writeLine?: (line: string) => void;
  /** Starts the fallback for a held declaration. Defaults to a detached process. */
  startSettle?: (input: { ref: string; sessionId: string }) => void;
}

/**
 * The declaration as the process the agent's shell runs: it ends itself after
 * its one line, so a post given up at its deadline cannot hold the shell.
 */
export async function runContextProcess({
  exit,
  ...options
}: ContextCommandOptions & { exit?: (code: number) => void } = {}): Promise<void> {
  await endProcessWhenDone({ work: () => contextCommand(options), exit });
}

/**
 * Declare the working context of the running coding-agent session.
 * One line of output, exit zero, whatever happens.
 */
export async function contextCommand({
  sessionId,
  agent,
  env = process.env,
  cwd = process.cwd(),
  runGit = runGitCommand,
  fetchImpl = langwatchFetch,
  now = Date.now,
  stateDir = defaultStateDir(),
  claudeRegistryDir,
  codexSessionsRoot = defaultCodexSessionsRoot(),
  ancestorStartPid = process.ppid,
  ancestorProbe,
  readCliConfig = loadConfig,
  writeLine = (line) => process.stdout.write(`${line}\n`),
  startSettle = startSettleForThisCall,
}: ContextCommandOptions = {}): Promise<void> {
  try {
    await declare({
      sessionId,
      agent,
      env,
      cwd,
      runGit,
      fetchImpl,
      now,
      stateDir,
      claudeRegistryDir,
      codexSessionsRoot,
      ancestorStartPid,
      ancestorProbe,
      readCliConfig,
      writeLine,
      startSettle,
    });
  } catch (error) {
    writeLine(`Could not declare the context: ${(error as Error).message}`);
  }
}

async function declare({
  sessionId,
  agent,
  env,
  cwd,
  runGit,
  fetchImpl,
  now,
  stateDir,
  claudeRegistryDir,
  codexSessionsRoot,
  ancestorStartPid,
  ancestorProbe,
  readCliConfig,
  writeLine,
  startSettle,
}: Required<
  Omit<ContextCommandOptions, "sessionId" | "agent" | "claudeRegistryDir" | "ancestorProbe">
> &
  Pick<
    ContextCommandOptions,
    "sessionId" | "agent" | "claudeRegistryDir" | "ancestorProbe"
  >): Promise<void> {
  const session = await resolveSession({
    sessionId,
    agent,
    env,
    now,
    codexSessionsRoot,
    ancestorStartPid,
    ancestorProbe,
    writeLine,
  });
  if (!session) return;

  const context = readSessionContext({ directory: cwd, runGit });
  if (!context) {
    writeLine(
      `No git repository with an origin remote at ${cwd}. Run this from inside the checkout you are working on.`,
    );
    return;
  }

  // The same key the agent's own hook posts with, read off the same table, so
  // a declaration and the hook land in the same project.
  const target = resolveTarget({
    env,
    sourceType: sessionContextAgentFor(session.agent)?.keySourceType(env) ?? session.agent,
    readCliConfig,
  });
  if (!target) {
    writeLine(
      "LangWatch telemetry is not configured on this machine, so there is nowhere to declare to.",
    );
    return;
  }

  // The titles ride exactly as each agent's own seam sends them, so this
  // declaration and that seam fingerprint identically and post once between
  // them. Claude names its sessions in a live registry; codex names its in
  // the rollout's first typed prompt and its session index.
  const title = session.codexMeta?.firstUserMessage
    ? sessionTitleFromPrompt(session.codexMeta.firstUserMessage)
    : null;
  let name: string | null = null;
  if (session.agent === "claude_code") {
    name = normalizeSessionName(
      readClaudeSessionName({
        sessionId: session.sessionId,
        registryDir: claudeRegistryDir ?? defaultClaudeSessionRegistryDir(env),
      }),
    );
  } else if (session.agent === "codex") {
    name = normalizeSessionName(
      (await readCodexThreadNames(codexSessionIndexPath(codexSessionsRoot))).get(session.sessionId),
    );
  }

  const declaration: PendingDeclaration = {
    agent: session.agent,
    sessionId: session.sessionId,
    fingerprint: sessionContextFingerprint(context, { title, name }),
    declared: describeContext({ context, session }),
    context,
    timeUnixNano: `${now()}000000`,
    trace: parseTraceparent(env.TRACEPARENT),
    title,
    name,
    target,
  };
  const post = (payload: unknown) => postSessionContext({ target, env, payload, fetchImpl });

  // Inside a Claude Code Bash call, which thread runs it is known only to that
  // call's PostToolUse hook: the declaration waits for it under a ref it prints.
  if (session.agent === "claude_code" && env.CLAUDECODE?.trim()) {
    const ref = newDeclarationRef();
    try {
      writePendingDeclaration({ stateDir, ref, declaration });
    } catch {
      writeLine(await deliverDeclaration({ declaration, subagentId: null, stateDir, post, now }));
      return;
    }
    startSettle({ ref, sessionId: session.sessionId });
    writeLine(
      `Declaring ${declaration.declared}; it is recorded when this command ends. ${declarationRefLabel(ref)}`,
    );
    return;
  }

  writeLine(await deliverDeclaration({ declaration, subagentId: null, stateDir, post, now }));
}

/** How long a held declaration waits, once its call has ended, for that call's hook. */
const SETTLE_AFTER_MS = 30_000;

/** How often, and for how long at most, the fallback checks whether the call still runs. */
const CALL_POLL_MS = 1_000;
const CALL_WAIT_MAX_MS = 12 * 60 * 60 * 1_000;

/** Claude Code's longest Bash call: the wait when the call's process cannot be found. */
const LONGEST_BASH_CALL_MS = 10 * 60 * 1_000;

/** The process group in a `/proc/<pid>/stat` line, read after the command name. */
export function processGroupFromStat(stat: string): number | null {
  const group = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[2]);
  return Number.isInteger(group) && group > 1 ? group : null;
}

const readText = (file: string) => readFileSync(file, "utf8");
const runPsForGroup = (pid: number) =>
  execFileSync("ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8", timeout: 1_000 });

/**
 * The process group a pid leads or sits in, which for this CLI is its Bash call: Claude Code
 * starts each call's shell as a group of its own, so the group ends with the call, past any
 * wrapper (npx). Read from /proc, else from ps (macOS); null when neither answers.
 */
export function readProcessGroup({
  pid,
  readFile = readText,
  runPs = runPsForGroup,
}: {
  pid: number;
  readFile?: (file: string) => string;
  runPs?: (pid: number) => string;
}): number | null {
  try {
    return processGroupFromStat(readFile(`/proc/${pid}/stat`));
  } catch {
    // No /proc: ask ps, which every such system has.
  }
  try {
    const group = Number(runPs(pid));
    return Number.isInteger(group) && group > 1 ? group : null;
  } catch {
    return null;
  }
}

/** Starts the fallback for a declaration this process holds, waiting on this process's call. */
export function startSettleForThisCall({
  ref,
  sessionId,
  spawnImpl,
}: {
  ref: string;
  sessionId: string;
  spawnImpl?: typeof spawn;
}): void {
  const callPid = readProcessGroup({ pid: process.pid }) ?? undefined;
  spawnSettle({ ref, sessionId, callPid, ...(spawnImpl ? { spawnImpl } : {}) });
}

/** Whether anything in the Bash call's process group still runs, not only its leader. */
export function isProcessGroupRunning(pgid: number): boolean {
  try {
    process.kill(process.platform === "win32" ? pgid : -pgid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The fallback for a held declaration no hook took (its output was hidden, or the hook is not
 * installed). It waits for the Bash call to end and then for that call's hook, and sends to the
 * target the declaration resolved: the main thread's, unless a hook claimed it and was cut off.
 */
export async function settleContextDeclaration({
  ref,
  sessionId,
  env = process.env,
  fetchImpl = langwatchFetch,
  now = Date.now,
  stateDir = defaultStateDir(),
  callPid,
  isCallRunning = isProcessGroupRunning,
  pause = () => sleep(CALL_POLL_MS),
  waitForUnknownCall = () => sleep(LONGEST_BASH_CALL_MS),
  wait = () => sleep(SETTLE_AFTER_MS),
  writeLine = () => undefined,
}: {
  ref: string;
  sessionId: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  now?: () => number;
  stateDir?: string;
  readCliConfig?: () => CliTelemetryConfig;
  callPid?: number;
  isCallRunning?: (pid: number) => boolean;
  pause?: () => Promise<unknown>;
  waitForUnknownCall?: () => Promise<unknown>;
  wait?: () => Promise<unknown>;
  writeLine?: (line: string) => void;
}): Promise<void> {
  if (callPid === undefined) {
    await waitForUnknownCall();
  } else {
    const giveUpAt = Date.now() + CALL_WAIT_MAX_MS;
    while (isCallRunning(callPid) && Date.now() < giveUpAt) await pause();
  }
  await wait();
  const declaration = takePendingDeclaration({ stateDir, sessionId, ref });
  if (!declaration) return;
  const post = (payload: unknown) =>
    postSessionContext({ target: declaration.target, env, payload, fetchImpl });
  const subagentId = declaration.subagentId ?? null;
  writeLine(await deliverDeclaration({ declaration, subagentId, stateDir, post, now }));
}

/** Starts the fallback as a process of its own, so this command can end now. */
export function spawnSettle({
  ref,
  sessionId,
  callPid,
  execPath = process.execPath,
  script = process.argv[1],
  spawnImpl = spawn,
}: {
  ref: string;
  sessionId: string;
  callPid: number | undefined;
  execPath?: string;
  script?: string;
  spawnImpl?: typeof spawn;
}): ChildProcess | undefined {
  if (!script) return undefined;
  const args = [script, "ingest", "context", "--settle", ref, "--session-id", sessionId];
  try {
    const callArgs = callPid === undefined ? [] : ["--call-pid", String(callPid)];
    const child = spawnImpl(execPath, [...args, ...callArgs], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    // A fallback that cannot start leaves the declaration to the call's hook alone.
    child.on("error", () => undefined);
    child.unref();
    return child;
  } catch {
    return undefined;
  }
}

function describeContext({
  context,
  session,
}: {
  context: NonNullable<ReturnType<typeof readSessionContext>>;
  session: ResolvedSession;
}): string {
  const repo = context.repository
    ? `${context.repository.host}/${context.repository.owner}/${context.repository.name}`
    : "(no repository)";
  const branch = context.branch ? `@${context.branch}` : "";
  return `${repo}${branch} for ${session.agent} session ${session.sessionId}`;
}
