/**
 * `langwatch ingest context`: the agent declares its repository and branch
 * from inside the checkout, fixing a standing agent whose hooks only ever
 * report its launch directory. Never exits non-zero or throws.
 */

import { spawn } from "node:child_process";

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
  startSettle = spawnSettle,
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

/** How long a held declaration waits for its call's hook before it is recorded anyway. */
const SETTLE_AFTER_MS = 30_000;

/**
 * The fallback for a held declaration no hook took (its output was hidden, or
 * the hook is not installed): recorded for the main thread, as before
 * subagents were told apart. A no-op once the hook has taken it.
 */
export async function settleContextDeclaration({
  ref,
  sessionId,
  env = process.env,
  fetchImpl = langwatchFetch,
  now = Date.now,
  stateDir = defaultStateDir(),
  readCliConfig = loadConfig,
  wait = () => new Promise((resolve) => setTimeout(resolve, SETTLE_AFTER_MS)),
  writeLine = () => undefined,
}: {
  ref: string;
  sessionId: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  now?: () => number;
  stateDir?: string;
  readCliConfig?: () => CliTelemetryConfig;
  wait?: () => Promise<unknown>;
  writeLine?: (line: string) => void;
}): Promise<void> {
  await wait();
  const declaration = takePendingDeclaration({ stateDir, sessionId, ref });
  if (!declaration) return;
  const target = resolveTarget({
    env,
    sourceType: sessionContextAgentFor(declaration.agent)?.keySourceType(env) ?? declaration.agent,
    readCliConfig,
  });
  if (!target) return;
  const post = (payload: unknown) => postSessionContext({ target, env, payload, fetchImpl });
  writeLine(await deliverDeclaration({ declaration, subagentId: null, stateDir, post, now }));
}

/** Starts the fallback as a process of its own, so this command can end now. */
function spawnSettle({ ref, sessionId }: { ref: string; sessionId: string }): void {
  const script = process.argv[1];
  if (!script) return;
  try {
    spawn(
      process.execPath,
      [script, "ingest", "context", "--settle", ref, "--session-id", sessionId],
      {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      },
    ).unref();
  } catch {
    // Without the fallback, a declaration no hook takes is simply not recorded.
    void 0;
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
