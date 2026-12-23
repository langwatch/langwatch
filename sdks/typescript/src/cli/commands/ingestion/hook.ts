import * as fs from "node:fs";
/**
 * `langwatch ingest hook <tool>`: runs at session start/end, posting one OTLP
 * log to join the session's traces to its repo/branch. NOTHING ON STDOUT EVER
 * (a hook's stdout is injected into the model's prompt) and ALWAYS EXIT ZERO.
 * @see specs/ai-governance/cli-wrappers/session-context-hook.feature
 */
import * as path from "node:path";

import {
  attributeProvidersDir,
  collectProviderAttributes,
  listAttributeProviders,
  type ProviderRunner,
} from "@/cli/utils/governance/attribute-providers";
import {
  type ProcessArgsReader,
  readClaudeLaunch,
  readProcessArgs,
} from "@/cli/utils/governance/claude-launch";
import {
  defaultClaudeSessionRegistryDir,
  GENERATED_NAME_SOURCE,
  readClaudePlaceholderName,
  readClaudeSessionNameEntry,
  readClaudeSessionPid,
} from "@/cli/utils/governance/claude-session-registry";
import { readClaudeFirstPromptTitle } from "@/cli/utils/governance/claude-transcript-title";
import { type GovernanceConfig, loadConfig } from "@/cli/utils/governance/config";
import {
  defaultStateDir,
  pruneStaleState,
  readFingerprint,
  stateFilePath,
  writeFingerprint,
} from "@/cli/utils/governance/hook-state";
import { type HealOutcome, healRevokedIngestKey } from "@/cli/utils/governance/ingest-key-heal";
import { TOOL_BY_SOURCE_TYPE } from "@/cli/utils/governance/otel-env-block";
import {
  DECLARATION_COMMAND,
  claimPendingDeclaration,
  declarationRefsIn,
  takePendingDeclaration,
} from "@/cli/utils/governance/pending-declarations";
import { readRushSession } from "@/cli/utils/governance/rush-session";
import {
  buildSessionContextLogPayload,
  normalizeSessionName,
  parseOtlpHeaders,
  parseTraceparent,
  sessionContextFingerprint,
} from "@/cli/utils/governance/session-context";
import {
  HOOK_TIMEOUT_SECONDS,
  type SessionContextAgent,
  sessionContextAgentFor,
} from "@/cli/utils/governance/session-context-agents";
import { drainSessionContextSpool } from "@/cli/utils/governance/session-context-spool";
import {
  readWiredExporterTarget,
  type WiredExporterTarget,
} from "@/cli/utils/governance/wired-target";
import { buildSdkIdentityHeaders } from "@/internal/api/request-headers";
import { LANGWATCH_SDK_VERSION } from "@/internal/constants";
import { resolveLogsEndpoint } from "@/internal/endpoint";
import { langwatchFetch } from "@/internal/http/langwatchFetch";

import { declareSessionAttributes } from "./attribute-declaration";
import { deliverDeclaration } from "./declaration-delivery";
import { endProcessWhenDone } from "./end-process";
import { type GitRunner, readSessionContext, runGitCommand } from "./git-context";
import { type HookInput, parseHookInput, readStdin } from "./hook-input";

/** How long the collector has to accept the record before we give up on it. */
const POST_TIMEOUT_MS = 3_000;

/**
 * The whole hook's time. Three of the agent's seconds stay spare: node has to
 * start, and a git call running when the budget ends blocks until it returns.
 */
export const HOOK_BUDGET_MS = (HOOK_TIMEOUT_SECONDS - 3) * 1_000;

export interface HookCommandOptions {
  /**
   * The agent the hook is running for: `claude-code`, `codex`, `opencode` or
   * `copilot`, one row of the session context agent table.
   */
  tool: string;
  env?: NodeJS.ProcessEnv;
  /** Reads the hook payload. Defaults to draining this process's stdin. */
  readInput?: () => Promise<string>;
  runGit?: GitRunner;
  fetchImpl?: typeof fetch;
  /** Wall clock in milliseconds. */
  now?: () => number;
  /** Where per-session fingerprints live. Defaults under the config home. */
  stateDir?: string;
  /** Claude's live session registry. Defaults under claude's config home. */
  claudeRegistryDir?: string;
  /** Reads a process's command line. Defaults to /proc on Linux and `ps` elsewhere. */
  readProcessArgs?: ProcessArgsReader;
  /** Reads the CLI's device config, the fallback telemetry target. */
  readCliConfig?: () => CliTelemetryConfig;
  /**
   * Repairs a personal ingest key the collector rejected: re-mints, rewrites
   * the wiring, returns the target to retry with. Injectable so a test needs
   * no login; defaults to the real healer.
   */
  healRevokedKey?: (params: {
    sourceType: string;
    rejectedToken: string | undefined;
    rejectedTokenSource?: "cache" | "wiring";
  }) => Promise<HealOutcome>;
  /**
   * Reads the target the AGENT's own exporter is wired to, out of its
   * settings file (#7958). Injectable so a test needs no home directory;
   * defaults to the real reader.
   */
  readWiredTarget?: (params: { agent: string }) => WiredExporterTarget | null;
  /** Where the attribute providers live. Defaults next to the CLI config. */
  providersDir?: string;
  /** Runs one attribute provider. Defaults to a child process. */
  runProvider?: ProviderRunner;
}

/**
 * The part of the device config the hook needs to reach a collector. Every
 * field is optional here (even though the config type requires it): a CLI
 * never signed in has none, which is "no telemetry configured", not an error.
 */
export type CliTelemetryConfig = Partial<
  Pick<GovernanceConfig, "control_plane_url" | "default_personal_ingest_keys" | "tool_project_keys">
>;

/** Where one record goes, what authenticates it, and which source named it. */
export interface TelemetryTarget {
  endpoint: string;
  headers: Record<string, string>;
  /**
   * Which of the three sources named this target. Read on a 401: only a
   * personal key is this device's to replace.
   */
  source: "environment" | "pin" | "personal";
}

/**
 * Emit the session's git context, once per distinct context per session.
 * Never writes stdout, never throws, never exits non-zero.
 */
export async function hookCommand({
  tool,
  env = process.env,
  readInput = readStdin,
  runGit = runGitCommand,
  fetchImpl = langwatchFetch,
  now = Date.now,
  stateDir = defaultStateDir(),
  claudeRegistryDir,
  readProcessArgs: readArgs = readProcessArgs,
  readCliConfig = loadConfig,
  healRevokedKey = healRevokedIngestKey,
  readWiredTarget = readWiredExporterTarget,
  providersDir,
  runProvider,
}: HookCommandOptions): Promise<void> {
  try {
    await runHook({
      providersDir: providersDir ?? attributeProvidersDir(env),
      runProvider,
      tool,
      env,
      readInput,
      runGit,
      fetchImpl,
      now,
      stateDir,
      claudeRegistryDir,
      readArgs,
      readCliConfig,
      healRevokedKey,
      readWiredTarget,
    });
  } catch (error) {
    debug({ message: `hook failed: ${(error as Error).message}`, env });
  }
}

/**
 * The hook as the process an agent spawns: it ends itself once the work is
 * done or its budget is spent, so nothing left open outlives the agent's timeout.
 */
export async function runHookProcess({
  budgetMs = HOOK_BUDGET_MS,
  exit,
  ...options
}: HookCommandOptions & {
  budgetMs?: number;
  exit?: (code: number) => void;
}): Promise<void> {
  await endProcessWhenDone({ work: () => hookCommand(options), budgetMs, exit });
}

async function runHook({
  tool,
  env,
  readInput,
  runGit,
  fetchImpl,
  now,
  stateDir,
  claudeRegistryDir,
  readArgs,
  readCliConfig,
  healRevokedKey,
  readWiredTarget,
  providersDir,
  runProvider,
}: {
  providersDir: string;
  runProvider?: ProviderRunner;
  tool: string;
  env: NodeJS.ProcessEnv;
  readInput: () => Promise<string>;
  runGit: GitRunner;
  fetchImpl: typeof fetch;
  now: () => number;
  stateDir: string;
  claudeRegistryDir?: string;
  readArgs: ProcessArgsReader;
  readCliConfig: () => CliTelemetryConfig;
  healRevokedKey: NonNullable<HookCommandOptions["healRevokedKey"]>;
  readWiredTarget: NonNullable<HookCommandOptions["readWiredTarget"]>;
}): Promise<void> {
  // A turn's attributes apply from the moment its prompt was submitted.
  const startedAtMs = now();
  const spec = sessionContextAgentFor(tool);
  if (!spec) {
    debug({ message: `no hook for tool '${tool}'`, env });
    return;
  }
  const agent = spec.agent;
  // Grok also runs the Claude Code hooks it finds, for its own session: the
  // record would make a phantom Claude row, so Grok's own hook reports instead.
  if (agent === "claude_code" && env.GROK_HOOK_EVENT?.trim()) {
    debug({ message: "the Claude Code hook was run by Grok; Grok's own hook reports", env });
    return;
  }
  // Which personal key this run posts with: the agent's own, or for an agent
  // with more than one surface, the one of the surface that ran the hook.
  const sourceType = spec.keySourceType(env);

  // Checked before stdin is read and before any git work: an agent with no
  // telemetry configured is the common case, and it must cost nothing but this
  // lookup. Reading first would spend the stdin deadline on a pipe the seam
  // may never close, for a payload nothing was ever going to be sent from.
  const target = resolveTarget({ env, sourceType, readCliConfig });
  if (!target) {
    debug({
      message: "no telemetry target in the environment or the CLI config",
      env,
    });
    return;
  }

  const raw = await readInput();
  const input = parseHookInput(raw);
  const ownSessionId = firstNonEmpty(
    input.sessionId,
    spec.sessionIdVar ? env[spec.sessionIdVar] : undefined,
  );
  // Grok gives a subagent a session of its own whose telemetry names no parent.
  // Its SubagentStart fires in the parent, so the record is the child's, linked.
  const isSubagentStart = input.hookEventName === "SubagentStart" && !!input.subagentId;
  const sessionId = isSubagentStart ? input.subagentId : ownSessionId;
  const parentSessionId = isSubagentStart ? ownSessionId : undefined;
  if (!sessionId) {
    debug({ message: "no session id in the hook input or the environment", env });
    return;
  }
  debug({
    message: `${input.hookEventName ?? "hook"} for session ${sessionId}`,
    env,
  });

  if (BASH_CALL_EVENTS.has(input.hookEventName ?? "")) {
    await deliverCallDeclarations({
      agent,
      input,
      stateDir,
      sessionId,
      now,
      env,
      fetchImpl,
    });
    return;
  }

  // A new prompt: the providers say where it came from, and that set holds
  // for every call until the next declaration. Nothing else is posted here.
  if (input.hookEventName === "UserPromptSubmit") {
    await declareTurnAttributes({
      sessionId,
      agent,
      raw,
      env,
      atMs: startedAtMs,
      providersDir,
      runProvider,
      post: (payload) => postSessionContext({ target, env, payload, fetchImpl }),
    });
    return;
  }

  // The end of a session that kept its transcript: its last Stop said everything.
  if (isClaudeEndWithTranscript({ agent, input })) {
    debug({ message: "the session kept its transcript, nothing to add at its end", env });
    return;
  }

  const own = await postOwnSessionContext({
    spec,
    agent,
    sessionId,
    parentSessionId,
    input,
    env,
    runGit,
    fetchImpl,
    now,
    stateDir,
    claudeRegistryDir,
    readArgs,
    target,
  });

  const liveTarget = await repairRejectedKey({
    agent,
    sourceType,
    env,
    target,
    own,
    now,
    stateDir,
    healRevokedKey,
  });

  // The record above posted with THIS CLI's key. The agent's own exporter
  // posts with whatever its settings file holds, and the two can drift — a
  // live cache over a revoked wiring 401s every span in silence while this
  // hook keeps succeeding (#7958). Probe the wired target once per session
  // so the one process that could notice actually asks.
  await probeWiredExporter({
    agent,
    sourceType,
    sessionId,
    env,
    fetchImpl,
    now,
    stateDir,
    cliTarget: liveTarget,
    readWiredTarget,
    healRevokedKey,
  });

  // Anything the agent declared from a shell that could not reach the
  // collector goes out now, last, so the declared checkout is the session's
  // current one. A collector that just gave no answer is not asked again.
  if (own.isCollectorUnreachable) return;
  await drainSessionContextSpool({
    stateDir,
    now,
    post: async (payload) => {
      const sent = await postSessionContext({ target: liveTarget, env, payload, fetchImpl });
      if (sent.status === null) throw new Error("the collector did not answer");
      return sent.ok;
    },
  });
}

/** A Bash call's hooks. PreToolUse, which older plugins still send, has nothing left to do. */
const BASH_CALL_EVENTS = new Set(["PreToolUse", "PostToolUse", "PostToolUseFailure"]);

/** How late a hook may start after its call; a declaration at the call's start still counts. */
const CALL_START_TOLERANCE_MS = 5_000;

/** The end of a Bash call, whether it succeeded or a later step in it failed. */
const BASH_CALL_ENDS = new Set(["PostToolUse", "PostToolUseFailure"]);

/**
 * A finished Bash call that ran the declaration records the declarations it printed, for the
 * thread that ran it: Claude Code names a subagent's calls with `agent_id`.
 */
async function deliverCallDeclarations({
  agent,
  input,
  stateDir,
  sessionId,
  now,
  env,
  fetchImpl,
}: {
  agent: string;
  input: HookInput;
  stateDir: string;
  sessionId: string;
  now: () => number;
  env: NodeJS.ProcessEnv;
  fetchImpl: typeof fetch;
}): Promise<void> {
  if (!BASH_CALL_ENDS.has(input.hookEventName ?? "") || agent !== "claude_code") return;
  if (!DECLARATION_COMMAND.test(input.toolCommand ?? "")) return;
  const subagentId = firstNonEmpty(input.agentId) ?? null;
  // A ref declared before this call began was printed again by it, not declared by it.
  const declaredSinceMs =
    input.toolDurationMs === undefined
      ? undefined
      : now() - input.toolDurationMs - CALL_START_TOLERANCE_MS;
  // Every ref is claimed for this thread before any send, so a hook its deadline cuts off
  // leaves each declaration for the fallback still naming the thread that ran it.
  const claimed = declarationRefsIn(input.toolOutput).flatMap((ref) => {
    const declaration = claimPendingDeclaration({
      stateDir,
      sessionId,
      ref,
      subagentId,
      declaredSinceMs,
    });
    return declaration ? [{ ref, declaration }] : [];
  });
  for (const { ref, declaration } of claimed) {
    const post = (payload: unknown) =>
      postSessionContext({ target: declaration.target, env, payload, fetchImpl });
    const line = await deliverDeclaration({ declaration, subagentId, stateDir, post, now });
    takePendingDeclaration({ stateDir, sessionId, ref });
    debug({ message: line, env });
  }
}

function isClaudeEndWithTranscript({ agent, input }: { agent: string; input: HookInput }): boolean {
  return (
    agent === "claude_code" && input.hookEventName === "SessionEnd" && !keptNoTranscript(input)
  );
}

/**
 * A 401 means the key is dead; the agent's exporter fails silently, so this is
 * where it's caught. A personal key is re-minted, rewired and retried; a pinned
 * key just reports. Returns the target to post anything further with.
 */
async function repairRejectedKey({
  agent,
  sourceType,
  env,
  target,
  own,
  now,
  stateDir,
  healRevokedKey,
}: {
  agent: string;
  sourceType: string;
  env: NodeJS.ProcessEnv;
  target: TelemetryTarget;
  own: OwnContextOutcome;
  now: () => number;
  stateDir: string;
  healRevokedKey: NonNullable<HookCommandOptions["healRevokedKey"]>;
}): Promise<TelemetryTarget> {
  let liveTarget = target;
  if (own.httpStatus !== 401 || !claimHealWindow({ stateDir, sourceType, now })) {
    return target;
  }
  // A pinned key is not this device's to replace: minting a personal one in
  // its place would move the session's telemetry into another project
  // without saying so. The healer declines a pinned tool for that same
  // reason, so the report is the whole repair, and the only person who can
  // make it is the one who pinned the key.
  if (target.source === "pin") {
    debug({
      message: "the pinned ingest key was rejected; not re-minted",
      env,
    });
    if (agent === "claude_code") notifyClaude(PINNED_REJECTED_NOTICE);
  } else {
    await healOrReport({
      agent,
      sourceType,
      env,
      target,
      own,
      stateDir,
      healRevokedKey,
      adoptHealed: (healed) => {
        liveTarget = healed;
      },
    });
  }
  return liveTarget;
}

/**
 * Posts one empty batch per session to Claude Code's wired target; a 401 runs the same heal
 * as the hook's own 401. Claude only: no other agent has a channel to report the outcome on.
 * Skipped when the wiring matches the target just posted with; offline asks again next hook.
 */
async function probeWiredExporter({
  agent,
  sourceType,
  sessionId,
  env,
  fetchImpl,
  now,
  stateDir,
  cliTarget,
  readWiredTarget,
  healRevokedKey,
}: {
  agent: string;
  sourceType: string;
  sessionId: string;
  env: NodeJS.ProcessEnv;
  fetchImpl: typeof fetch;
  now: () => number;
  stateDir: string;
  cliTarget: TelemetryTarget;
  readWiredTarget: NonNullable<HookCommandOptions["readWiredTarget"]>;
  healRevokedKey: NonNullable<HookCommandOptions["healRevokedKey"]>;
}): Promise<void> {
  if (agent !== "claude_code") return;
  const wired = readWiredTarget({ agent });
  if (!wired) return;
  if (wired.endpoint === cliTarget.endpoint && wired.token === bearerOf(cliTarget.headers)) {
    return;
  }
  if (!claimProbeMarker({ stateDir, agent, sessionId })) return;

  const target: TelemetryTarget = {
    endpoint: wired.endpoint,
    headers: { Authorization: `Bearer ${wired.token}` },
    source: "personal",
  };
  const probe = await postSessionContext({
    target,
    env,
    payload: { resourceLogs: [] },
    fetchImpl,
  });
  if (probe.status === null) {
    // Offline says nothing about the key. Ask again next hook.
    releaseProbeMarker({ stateDir, agent, sessionId });
    return;
  }
  if (probe.status === 401) {
    await healWiredRejection({ sourceType, env, now, stateDir, wired, healRevokedKey });
  }
}

/** The wired key was refused: heal it as the hook's own 401 would be, or report it. */
async function healWiredRejection({
  sourceType,
  env,
  now,
  stateDir,
  wired,
  healRevokedKey,
}: {
  sourceType: string;
  env: NodeJS.ProcessEnv;
  now: () => number;
  stateDir: string;
  wired: WiredExporterTarget;
  healRevokedKey: NonNullable<HookCommandOptions["healRevokedKey"]>;
}): Promise<void> {
  debug({
    message: `the agent's wired ingest key was refused by ${wired.endpoint}`,
    env,
  });
  if (!claimHealWindow({ stateDir, sourceType, now })) return;
  const outcome = await healRevokedKey({
    sourceType,
    rejectedToken: wired.token,
    rejectedTokenSource: "wiring",
  }).catch((error: Error) => {
    debug({ message: `wired heal failed: ${error.message}`, env });
    return { status: "failed" } as const;
  });
  if (outcome.status === "declined") {
    releaseHealWindow({ stateDir, sourceType });
  }
  if (outcome.status === "healed") {
    debug({ message: "the agent's wiring was re-minted and rewritten", env });
    notifyClaude(HEAL_NOTICE);
  } else if (outcome.status === "expired") {
    notifyClaude(SIGNED_OUT_NOTICE);
  } else {
    notifyClaude(wiredRefusedNotice(wired.endpoint));
  }
}

/** What the user reads when the agent's wiring is refused and stays dead. */
function wiredRefusedNotice(endpoint: string): string {
  return `LangWatch: your agent's telemetry is being refused by ${endpoint}, so its spans are not being recorded. Run \`langwatch instrument claude\` to rewire this machine.`;
}

/** Where the once-per-session wired-probe marker lives. */
function probeMarkerFile({
  stateDir,
  agent,
  sessionId,
}: {
  stateDir: string;
  agent: string;
  sessionId: string;
}): string {
  const name = `probe-${agent}-${sessionId}`.replace(/[^A-Za-z0-9._-]/g, "_");
  return path.join(stateDir, `${name.slice(0, 128)}.json`);
}

/**
 * Claim this session's one wired probe, by exclusive create like the heal
 * window. Pruned with the rest of the session state after seven days.
 */
function claimProbeMarker(params: { stateDir: string; agent: string; sessionId: string }): boolean {
  const file = probeMarkerFile(params);
  try {
    fs.writeFileSync(file, "", { flag: "wx" });
    return true;
  } catch {
    try {
      fs.mkdirSync(params.stateDir, { recursive: true });
      fs.writeFileSync(file, "", { flag: "wx" });
      return true;
    } catch {
      return false;
    }
  }
}

/** Hand the probe back: an offline answer must not spend the session's one ask. */
function releaseProbeMarker(params: { stateDir: string; agent: string; sessionId: string }): void {
  try {
    fs.rmSync(probeMarkerFile(params), { force: true });
  } catch {
    // Nothing to release, or nothing we may remove: the next session prunes.
  }
}

/**
 * Re-mint the personal key the collector rejected, rewrite the tool's wiring,
 * retry the record, and tell the user what became of it.
 */
async function healOrReport({
  agent,
  sourceType,
  env,
  target,
  own,
  stateDir,
  healRevokedKey,
  adoptHealed,
}: {
  agent: string;
  /** The source type the rejected personal key is cached under. */
  sourceType: string;
  env: NodeJS.ProcessEnv;
  target: TelemetryTarget;
  own: OwnContextOutcome;
  stateDir: string;
  healRevokedKey: NonNullable<HookCommandOptions["healRevokedKey"]>;
  adoptHealed: (target: TelemetryTarget) => void;
}): Promise<void> {
  const outcome = await healRevokedKey({
    sourceType,
    rejectedToken: bearerOf(target.headers),
  }).catch((error: Error) => {
    debug({ message: `heal failed: ${error.message}`, env });
    return { status: "failed" } as const;
  });
  // Only an attempt spends the window. A decline is read off the config
  // without touching the platform, so holding the window would cost nothing
  // to repeat and would silence the next 401 that this device CAN repair.
  if (outcome.status === "declined") {
    releaseHealWindow({ stateDir, sourceType });
  }
  if (outcome.status === "healed") {
    const healed: TelemetryTarget = { ...outcome.target, source: "personal" };
    adoptHealed(healed);
    debug({ message: "ingest key re-minted and wiring rewritten", env });
    await own.retry?.(healed);
    if (agent === "claude_code") notifyClaude(HEAL_NOTICE);
  } else if (outcome.status === "withheld") {
    // The platform did not revoke this key itself, so a person may have.
    // The device stays dead until a person sets it up again, so the only
    // repair is to say so.
    debug({ message: "ingest key was revoked by a person; not re-minted", env });
    if (agent === "claude_code") notifyClaude(REVOKED_NOTICE);
  } else if (outcome.status === "expired") {
    // The platform refused the device's session, so nothing here can mint.
    // Without this line the session ends with telemetry silently going
    // nowhere and no sign of why.
    debug({ message: "device session is signed out; not re-minted", env });
    if (agent === "claude_code") notifyClaude(SIGNED_OUT_NOTICE);
  }
}

/** What the user reads after a heal; Claude Code shows `systemMessage`. */
const HEAL_NOTICE =
  "LangWatch: the ingest key this machine exports with had been revoked. A new key was minted and wired; restart Claude Code so telemetry resumes.";

/** What the user reads when the key was revoked on purpose and stays dead. */
const REVOKED_NOTICE =
  "LangWatch: the ingest key this machine exports with was revoked and was not replaced. Run `langwatch instrument claude` to set this machine up again.";

/** What the user reads when the key this tool is pinned to stops working. */
const PINNED_REJECTED_NOTICE =
  "LangWatch: the ingest key this machine is pinned to was rejected, so telemetry is not being recorded. A pinned key is never replaced automatically. Run `langwatch instrument claude --key <ingest-key>` or `--project <id>` with a live key.";

/** What the user reads when the device is signed out of LangWatch. */
const SIGNED_OUT_NOTICE =
  "LangWatch: this machine is signed out, so its ingest key could not be checked or replaced and telemetry is not being recorded. Run `langwatch login --device` and then `langwatch instrument claude`.";

/** How long one heal attempt stands before the hook tries again. */
const HEAL_THROTTLE_MS = 10 * 60 * 1000;

/**
 * One heal window per cached key, so the two Copilot surfaces each repair
 * their own; for every single-surface agent the source type is its agent id.
 */
function healStateFile({ stateDir, sourceType }: { stateDir: string; sourceType: string }): string {
  return path.join(stateDir, `heal-${sourceType}.json`);
}

/**
 * Take this key's heal window, or report another attempt holds it, via an
 * exclusive create so two sessions reading the same 401 can't both re-mint.
 * A stale claim is replaced through its own exclusive takeover marker.
 */
function claimHealWindow({
  stateDir,
  sourceType,
  now,
}: {
  stateDir: string;
  sourceType: string;
  now: () => number;
}): boolean {
  const file = healStateFile({ stateDir, sourceType });
  const marker = `${file}.takeover`;
  const claim = JSON.stringify({ attemptedAt: now() });
  const write = (at: string): "claimed" | "taken" | "unwritable" => {
    try {
      fs.writeFileSync(at, claim, { flag: "wx" });
      return "claimed";
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EEXIST" ? "taken" : "unwritable";
    }
  };

  try {
    fs.mkdirSync(stateDir, { recursive: true });
  } catch {
    return true;
  }

  if (write(file) !== "taken") return true;
  if (standingClaimIsFresh({ file, now })) return false;
  if (!claimTakeover({ marker, now, write })) return false;
  try {
    fs.rmSync(file, { force: true });
    return write(file) !== "taken";
  } finally {
    try {
      fs.rmSync(marker, { force: true });
    } catch {
      // The next stale claim reclaims it by its own age; a marker left behind
      // costs this device one heal window, never the heal itself.
      void 0;
    }
  }
}

/** Whether this hook won the right to replace a claim it read as stale. */
function claimTakeover({
  marker,
  now,
  write,
}: {
  marker: string;
  now: () => number;
  write: (at: string) => "claimed" | "taken" | "unwritable";
}): boolean {
  if (write(marker) !== "taken") return true;
  if (standingClaimIsFresh({ file: marker, now })) return false;
  try {
    fs.rmSync(marker, { force: true });
  } catch {
    return false;
  }
  return write(marker) !== "taken";
}

/** Whether the claim on disk is young enough to still stand for its run. */
function standingClaimIsFresh({ file, now }: { file: string; now: () => number }): boolean {
  try {
    const raw = fs.readFileSync(file, "utf8");
    const attemptedAt = Number((JSON.parse(raw) as { attemptedAt?: number }).attemptedAt);
    return Number.isFinite(attemptedAt) && now() - attemptedAt < HEAL_THROTTLE_MS;
  } catch {
    return false;
  }
}

/** Hand the window back, for an outcome that never reached the platform. */
function releaseHealWindow({
  stateDir,
  sourceType,
}: {
  stateDir: string;
  sourceType: string;
}): void {
  try {
    fs.rmSync(healStateFile({ stateDir, sourceType }), { force: true });
  } catch {
    // A claim we cannot clear stands for the window, costing one repair.
    void 0;
  }
}

/** The bearer token in a target's headers, without the scheme. */
function bearerOf(headers: Record<string, string>): string | undefined {
  const value = headers.Authorization ?? headers.authorization;
  const token = value?.replace(/^Bearer\s+/i, "").trim();
  if (!token) return undefined;
  return token;
}

/**
 * The one line the hook ever writes to stdout. Claude Code reads a hook's
 * stdout as JSON and shows `systemMessage` to the user; it carries no
 * `additionalContext`, so nothing reaches the model.
 */
function notifyClaude(message: string): void {
  process.stdout.write(`${JSON.stringify({ systemMessage: message })}\n`);
}

/**
 * Ask the installed providers where this prompt came from and declare their
 * merged answer for the turn. No providers installed is the common case and
 * costs one directory read.
 */
async function declareTurnAttributes({
  sessionId,
  agent,
  raw,
  env,
  atMs,
  providersDir,
  runProvider,
  post,
}: {
  sessionId: string;
  agent: string;
  /** The hook payload exactly as it arrived; each provider reads it on stdin. */
  raw: string;
  env: NodeJS.ProcessEnv;
  atMs: number;
  providersDir: string;
  runProvider?: ProviderRunner;
  post: Parameters<typeof declareSessionAttributes>[0]["post"];
}): Promise<void> {
  const providers = listAttributeProviders(providersDir);
  if (providers.length === 0) {
    debug({ message: `no attribute providers in ${providersDir}`, env });
    return;
  }
  const attributes = await collectProviderAttributes({
    providers,
    input: raw,
    env,
    ...(runProvider ? { run: runProvider } : {}),
  });
  const ok = await declareSessionAttributes({
    sessionId,
    agent,
    attributes,
    atMs,
    fromPrompt: true,
    env,
    post,
  });
  debug({
    message: `turn attributes ${ok ? "posted" : "refused"}: ${JSON.stringify(attributes)}`,
    env,
  });
}

/** The claude events by which every session that keeps a transcript has written it. */
const TRANSCRIPT_WRITTEN_EVENTS: ReadonlySet<string> = new Set(["Stop", "SessionEnd"]);

/**
 * A claude run started with `--no-session-persistence` never writes the transcript
 * its hooks are told about; by the end of a turn, every other session has. A turn
 * whose model call failed fires no Stop, only the SessionEnd that follows it.
 */
function keptNoTranscript(input: ReturnType<typeof parseHookInput>): boolean {
  if (!TRANSCRIPT_WRITTEN_EVENTS.has(input.hookEventName ?? "") || !input.transcriptPath) {
    return false;
  }
  return !fs.existsSync(input.transcriptPath);
}

/** The session's name, lineage and title fix, from the harness, rush and claude's command line. */
function readSessionIdentity({
  agent,
  sessionId,
  parentSessionId,
  input,
  env,
  registryDir,
  readArgs,
}: {
  agent: string;
  sessionId: string;
  parentSessionId?: string;
  input: ReturnType<typeof parseHookInput>;
  env: NodeJS.ProcessEnv;
  registryDir: string;
  readArgs: ProcessArgsReader;
}): {
  name: string | null;
  lineageParent: string | undefined;
  auxiliary: boolean;
  placeholderName: string | null;
  title: string | null;
} {
  // The session's own name: the harness's (pi sends it, claude's registry shows a
  // mid-session /rename), else the rush session's, else the title claude
  // generated on its own. A session another rush session started is linked to
  // that one.
  const rush = readRushSession({ sessionId, env });
  const claudeName =
    agent === "claude_code" ? readClaudeSessionNameEntry({ sessionId, registryDir }) : null;
  const claudeGivenName =
    claudeName !== null && claudeName.nameSource !== GENERATED_NAME_SOURCE ? claudeName.name : null;
  const name = normalizeSessionName(
    input.sessionTitle ?? claudeGivenName ?? rush?.name ?? claudeName?.name ?? null,
  );
  // Claude's telemetry says neither whether a run keeps a transcript nor which
  // session a fork continues; its command line does. A tool's own claude job
  // (no transcript) is marked so the Sessions list leaves it out, and a fork
  // is linked to the session it was forked from.
  const launch =
    agent === "claude_code"
      ? readClaudeLaunch({ pid: readClaudeSessionPid({ sessionId, registryDir }), readArgs })
      : null;
  const lineageParent = parentSessionId ?? launch?.forkedFrom ?? rush?.spawnedBy ?? undefined;
  const auxiliary =
    launch?.isHelper === true || (agent === "claude_code" && keptNoTranscript(input));
  // An unnamed claude session only holds the placeholder claude made up
  // (`langwatch-81`), which an older hook posted as the session's name. It
  // rides along so the platform drops it, with the first typed prompt as the
  // title to put back, when prompts are logged at all.
  const placeholderName =
    agent === "claude_code" && name === null
      ? readClaudePlaceholderName({ sessionId, registryDir })
      : null;
  const title =
    placeholderName !== null && arePromptsLogged(env)
      ? readClaudeFirstPromptTitle(input.transcriptPath)
      : null;
  return { name, lineageParent, auxiliary, placeholderName, title };
}

/**
 * Post the context of the directory this hook runs in. Every reason not to
 * post is a debug line and a return: a hook is never allowed to be why a
 * session broke.
 */
async function postOwnSessionContext({
  spec,
  agent,
  sessionId,
  parentSessionId,
  input,
  env,
  runGit,
  fetchImpl,
  now,
  stateDir,
  claudeRegistryDir,
  readArgs,
  target,
}: {
  spec: SessionContextAgent;
  agent: string;
  sessionId: string;
  parentSessionId?: string;
  input: ReturnType<typeof parseHookInput>;
  env: NodeJS.ProcessEnv;
  runGit: GitRunner;
  fetchImpl: typeof fetch;
  now: () => number;
  stateDir: string;
  claudeRegistryDir?: string;
  readArgs: ProcessArgsReader;
  target: TelemetryTarget;
}): Promise<OwnContextOutcome> {
  const projectDir = spec.projectDirVar ? env[spec.projectDirVar] : undefined;
  const directory = firstNonEmpty(input.cwd, projectDir) ?? process.cwd();
  const { name, lineageParent, auxiliary, placeholderName, title } = readSessionIdentity({
    agent,
    sessionId,
    parentSessionId,
    input,
    env,
    registryDir: claudeRegistryDir ?? defaultClaudeSessionRegistryDir(env),
    readArgs,
  });
  // Outside a repository the record can still carry the session's name or its
  // lineage, and either alone is worth a post: the name labels the session
  // before its first prompt, the lineage keeps a helper run off the list.
  const context = readSessionContext({ directory, runGit }) ?? {};
  const hasIdentity = Boolean(name ?? lineageParent ?? placeholderName) || auxiliary;
  if (!context.repository && !hasIdentity) {
    debug({
      message: `no git repository with an origin remote at ${directory}`,
      env,
    });
    return { httpStatus: null };
  }

  const fingerprint = sessionContextFingerprint(context, {
    title,
    name,
    parentSessionId: lineageParent,
    auxiliary,
    placeholderName,
  });
  pruneStaleState({ stateDir, now });

  const stateFile = stateFilePath({ stateDir, agent, sessionId });
  if (readFingerprint(stateFile) === fingerprint) {
    debug({ message: "context unchanged since the last post", env });
    return { httpStatus: null };
  }

  const payload = buildSessionContextLogPayload({
    sessionId,
    agent,
    context,
    // OTLP timestamps are nanoseconds since the epoch, as a string.
    timeUnixNano: `${now()}000000`,
    scopeVersion: LANGWATCH_SDK_VERSION,
    trace: parseTraceparent(env.TRACEPARENT),
    title,
    name,
    parentSessionId: lineageParent,
    auxiliary,
    placeholderName,
  });

  const recordFingerprint = (): void => {
    try {
      writeFingerprint({ stateFile, fingerprint, now });
    } catch (error) {
      // A fingerprint we cannot record costs one duplicate record next time.
      debug({
        message: `could not record the fingerprint: ${(error as Error).message}`,
        env,
      });
    }
    debug({ message: `posted ${fingerprint}`, env });
  };

  const posted = await postSessionContext({
    target,
    env,
    payload,
    fetchImpl,
  });
  if (!posted.ok) {
    return {
      httpStatus: posted.status,
      isCollectorUnreachable: posted.status === null,
      retry: async (healed) => {
        const again = await postSessionContext({
          target: healed,
          env,
          payload,
          fetchImpl,
        });
        if (again.ok) recordFingerprint();
        return again.ok;
      },
    };
  }

  recordFingerprint();
  return { httpStatus: posted.status };
}

/**
 * How the hook's own post went: the collector's status (null when nothing
 * was sent), and, after a rejection, a way to send the same record again to
 * a healed target and record its fingerprint on success.
 */
interface OwnContextOutcome {
  httpStatus: number | null;
  /** The post got no answer at all: the collector is down or unreachable. */
  isCollectorUnreachable?: boolean;
  retry?: (target: TelemetryTarget) => Promise<boolean>;
}

/**
 * Where to post the record: env first, but not the only source -- Claude
 * Code strips every `OTEL_*` var from hooks it spawns. Falls back to the
 * device config's pin, then the personal key. Null means no source can name a collector.
 */
export function resolveTarget({
  env,
  sourceType,
  readCliConfig,
}: {
  env: NodeJS.ProcessEnv;
  /**
   * The source type the personal key is cached under. The pin is keyed by
   * the tool slug, read off this through the same table.
   */
  sourceType: string;
  readCliConfig: () => CliTelemetryConfig;
}): TelemetryTarget | null {
  const fromEnv = resolveLogsEndpoint(env);
  if (fromEnv) {
    return {
      endpoint: fromEnv,
      headers: parseOtlpHeaders(env.OTEL_EXPORTER_OTLP_HEADERS),
      source: "environment",
    };
  }

  const config = readCliConfig();
  const controlPlane = config.control_plane_url;

  // A pin from `langwatch instrument` wins over the personal key (and its
  // endpoint with it) while it stands -- an explicit choice of where this
  // tool's data goes. `installTelemetryWiring` picks the same credential for
  // the env block, so the record posted here and exported traces land together.
  const pinned = config.tool_project_keys?.[TOOL_BY_SOURCE_TYPE[sourceType] ?? sourceType];
  const pinnedSecret = pinned?.secret?.trim();
  if (pinnedSecret) {
    const pinnedEndpoint = logsEndpointUnder(pinned?.endpoint ?? controlPlane);
    // A pin with nowhere to send is still a pin: falling through to the
    // personal key would post this tool's context into another project.
    if (!pinnedEndpoint) return null;
    return {
      endpoint: pinnedEndpoint,
      headers: { Authorization: `Bearer ${pinnedSecret}` },
      source: "pin",
    };
  }

  const endpoint = logsEndpointUnder(controlPlane);
  const secret = config.default_personal_ingest_keys?.[sourceType]?.secret?.trim();
  if (!endpoint || !secret) return null;

  return {
    endpoint,
    headers: { Authorization: `Bearer ${secret}` },
    source: "personal",
  };
}

/** The OTLP logs path under a control plane base, or null when there is none. */
function logsEndpointUnder(base: string | undefined): string | null {
  const normalized = base?.trim().replace(/\/+$/, "");
  return normalized ? `${normalized}/api/otel/v1/logs` : null;
}

export async function postSessionContext({
  target,
  env,
  payload,
  fetchImpl,
}: {
  target: TelemetryTarget;
  env: NodeJS.ProcessEnv;
  payload: unknown;
  fetchImpl: typeof fetch;
}): Promise<{ ok: boolean; status: number | null }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), POST_TIMEOUT_MS);
  try {
    const response = await fetchImpl(target.endpoint, {
      method: "POST",
      headers: {
        ...target.headers,
        ...buildSdkIdentityHeaders({ surface: "cli" }),
        // Last, so a headers variable carrying its own content-type cannot
        // mislabel a body we know the encoding of.
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!response.ok) {
      debug({ message: `collector answered ${response.status}`, env });
      return { ok: false, status: response.status };
    }
    return { ok: true, status: response.status };
  } catch (error) {
    debug({ message: `post failed: ${(error as Error).message}`, env });
    return { ok: false, status: null };
  } finally {
    clearTimeout(timer);
  }
}

function firstNonEmpty(...values: (string | undefined)[]): string | undefined {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return undefined;
}

function debug({ message, env }: { message: string; env: NodeJS.ProcessEnv }): void {
  if (!env.DEBUG?.includes("langwatch")) return;
  process.stderr.write(`langwatch:hook ${message}\n`);
}

/**
 * Whether the session's own telemetry carries prompt text. A title read from
 * the transcript is prompt text, so it is only sent where prompts already go.
 */
function arePromptsLogged(env: NodeJS.ProcessEnv): boolean {
  const value = env.OTEL_LOG_USER_PROMPTS?.trim().toLowerCase();
  return value === "1" || value === "true";
}
