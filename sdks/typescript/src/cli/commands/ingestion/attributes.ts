/**
 * `langwatch ingest attributes key=value ...`: declare the attributes of the
 * turns that follow. One line of output, exit zero, whatever happens.
 * Spec: specs/ai-governance/cli-wrappers/session-attributes.feature
 */

import { defaultCodexSessionsRoot } from "@/cli/utils/governance/codex-rollout-otlp";
import { loadConfig } from "@/cli/utils/governance/config";
import { defaultStateDir } from "@/cli/utils/governance/hook-state";
import { parseAttributeArguments } from "@/cli/utils/governance/session-attributes";
import { sessionContextAgentFor } from "@/cli/utils/governance/session-context-agents";
import { langwatchFetch } from "@/internal/http/langwatchFetch";

import { declarationDestination, declareSessionAttributes } from "./attribute-declaration";
import { resolveSession } from "./context-session";
import { endProcessWhenDone } from "./end-process";
import { type CliTelemetryConfig, postSessionContext, resolveTarget } from "./hook";

export interface AttributesCommandOptions {
  /** `key=value` pairs. */
  pairs?: string[];
  clear?: boolean;
  sessionId?: string;
  agent?: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  now?: () => number;
  stateDir?: string;
  readCliConfig?: () => CliTelemetryConfig;
  writeLine?: (line: string) => void;
}

export async function runAttributesProcess({
  exit,
  ...options
}: AttributesCommandOptions & { exit?: (code: number) => void } = {}): Promise<void> {
  await endProcessWhenDone({ work: () => attributesCommand(options), exit });
}

export async function attributesCommand({
  pairs = [],
  clear = false,
  sessionId,
  agent,
  env = process.env,
  fetchImpl = langwatchFetch,
  now = Date.now,
  stateDir = defaultStateDir(),
  readCliConfig = loadConfig,
  writeLine = (line) => process.stdout.write(`${line}\n`),
}: AttributesCommandOptions = {}): Promise<void> {
  try {
    const atMs = now();
    const { attributes, rejected } = parseAttributeArguments(pairs);
    if (rejected.length > 0) {
      writeLine(
        `Left out ${rejected.join(", ")}: keys are <namespace>.<name> in lowercase, outside reserved namespaces such as langwatch, session and gen_ai, and values must not look like secrets.`,
      );
    }
    if (!clear && Object.keys(attributes).length === 0) {
      writeLine("Nothing to declare. Pass key=value pairs, or --clear.");
      return;
    }

    // With only a session id, the session is claude's: that is the agent whose
    // hooks a tool hands messages through.
    const session = await resolveSession({
      sessionId,
      agent: agent ?? (sessionId ? "claude_code" : undefined),
      env,
      now,
      codexSessionsRoot: defaultCodexSessionsRoot(),
      ancestorStartPid: process.ppid,
      writeLine,
    });
    if (!session) return;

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

    const declared = clear ? {} : attributes;
    const outcome = await declareSessionAttributes({
      sessionId: session.sessionId,
      agent: session.agent,
      attributes: declared,
      atMs,
      destination: declarationDestination(target),
      clearWhenUnknown: clear,
      env,
      stateDir,
      now,
      post: (payload) => postSessionContext({ target, env, payload, fetchImpl }),
    });
    const described = `${JSON.stringify(declared)} for ${session.agent} session ${session.sessionId}`;
    if (outcome === "posted") writeLine(`Declared ${described}`);
    else if (outcome === "unchanged") writeLine(`Already declared ${described}`);
    else writeLine(`LangWatch did not accept ${described}`);
  } catch (error) {
    writeLine(`Could not declare the attributes: ${(error as Error).message}`);
  }
}
