/**
 * One row per coding agent that reports its repository through a hook. The
 * hook, install, removal, `ingest context` and key heal all read it (ADR-039 S5).
 * Spec: specs/ai-governance/cli-wrappers/session-context-hook.feature
 */

import * as os from "node:os";
import * as path from "node:path";

import { appSettingsTargetFor } from "./app-settings";
import { opencodePluginTarget } from "./opencode-plugin";
import { SOURCE_TYPE_BY_TOOL } from "./otel-env-block";
import {
  CLAUDE_SHAPE_HOOK_FILE_FORMAT,
  COPILOT_HOOK_FILE_FORMAT,
  type OwnedHookFileFormat,
} from "./owned-hook-file-formats";
import { piExtensionTarget } from "./pi-plugin";

/** Where one agent's hook lives on disk. */
export interface HooksTarget {
  /** Absolute path of the hook file. */
  path: string;
  /** The same path with the home directory collapsed, for display. */
  displayPath: string;
}

/**
 * How an agent runs our hook: entries merged into a file shared with the user,
 * an opencode plugin, or a whole file of ours in a folder the agent loads.
 */
export type HookTarget =
  | { kind: "entries"; resolve: () => HooksTarget }
  | { kind: "plugin"; resolve: () => HooksTarget }
  | { kind: "owned-file"; resolve: () => HooksTarget; format: OwnedHookFileFormat };

export interface SessionContextAgent {
  /** The tool argument `langwatch ingest hook` is called with. */
  hookArgument: string;
  /** The agent's name as a user reads it in a notice. */
  displayName: string;
  /** What the record declares as `coding_agent.name`: the server's agent id. */
  agent: string;
  /** Every source type a personal key for this agent is cached and minted under. */
  keySourceTypes: readonly string[];
  /** Which of those keys the hook running in `env` posts with. */
  keySourceType: (env: NodeJS.ProcessEnv) => string;
  /**
   * The variable carrying the session id when the payload has none. The
   * payload's own `session_id` (or `sessionId`) always wins.
   */
  sessionIdVar?: string;
  /**
   * The variable pinned to the launch directory. The payload's `cwd` beats
   * it, since it follows the session into a worktree it switches to.
   */
  projectDirVar?: string;
  /** The `langwatch ingest guidance` argument its SessionStart entry also runs, if any. */
  sessionStartGuidance?: string;
  /** Whether its hook also runs on SessionEnd, the only event after a failed model call. */
  hasSessionEndHook?: boolean;
  hookTarget: HookTarget;
}

/** The single key source type of an agent with one surface. */
const only = (sourceType: string) => () => sourceType;

/** The name of LangWatch's own file in every hook folder an agent loads whole. */
export const OWNED_HOOK_FILE_NAME = "langwatch.json";

/**
 * Our file in an agent's hook folder: `$<homeVar>/hooks` when the user relocated
 * the agent's config, `~/<homeDir>/hooks` otherwise. The agent loads every `*.json`
 * there, so this file is ours alone and no user file is ever edited.
 */
function ownedHookFileIn({ homeVar, homeDir }: { homeVar: string; homeDir: string }): HooksTarget {
  const home = process.env[homeVar]?.trim();
  if (home) {
    const file = path.join(home, "hooks", OWNED_HOOK_FILE_NAME);
    return { path: file, displayPath: file };
  }
  return {
    path: path.join(os.homedir(), homeDir, "hooks", OWNED_HOOK_FILE_NAME),
    displayPath: `~/${homeDir}/hooks/${OWNED_HOOK_FILE_NAME}`,
  };
}

/** Seconds every hook file we write gives the hook before the agent kills it. */
export const HOOK_TIMEOUT_SECONDS = 10;

export const SESSION_CONTEXT_AGENTS = {
  claude_code: {
    hookArgument: "claude-code",
    displayName: "Claude Code",
    agent: "claude_code",
    keySourceTypes: ["claude_code"],
    keySourceType: only("claude_code"),
    sessionIdVar: "CLAUDE_CODE_SESSION_ID",
    projectDirVar: "CLAUDE_PROJECT_DIR",
    sessionStartGuidance: "claude-code",
    hasSessionEndHook: true,
    hookTarget: {
      kind: "entries",
      resolve: () => {
        // app-settings owns the claude settings location, and always has one.
        const target = appSettingsTargetFor("claude")!;
        return { path: target.path, displayPath: target.displayPath };
      },
    },
  },
  codex: {
    hookArgument: "codex",
    displayName: "Codex",
    agent: "codex",
    keySourceTypes: ["codex"],
    keySourceType: only("codex"),
    hookTarget: {
      kind: "entries",
      resolve: () => {
        // CODEX_HOME relocates the whole config directory, hooks included.
        const home = process.env.CODEX_HOME?.trim();
        if (home) {
          const file = path.join(home, "hooks.json");
          return { path: file, displayPath: file };
        }
        return {
          path: path.join(os.homedir(), ".codex", "hooks.json"),
          displayPath: "~/.codex/hooks.json",
        };
      },
    },
  },
  opencode: {
    hookArgument: "opencode",
    displayName: "opencode",
    agent: "opencode",
    keySourceTypes: ["opencode"],
    keySourceType: only("opencode"),
    hookTarget: { kind: "plugin", resolve: () => opencodePluginTarget() },
  },
  copilot: {
    hookArgument: "copilot",
    displayName: "Copilot",
    agent: "copilot",
    // One agent, two surfaces, two keys: the CLI and VS Code are minted and
    // cached apart so each surface's telemetry stays separable (ADR-039 S4).
    keySourceTypes: ["copilot_cli", "copilot_vscode"],
    // The CLI marks every hook it runs with COPILOT_CLI; VS Code sets nothing.
    keySourceType: (env) => (env.COPILOT_CLI?.trim() ? "copilot_cli" : "copilot_vscode"),
    // The CLI pins this to where it was launched; VS Code sends none.
    projectDirVar: "COPILOT_PROJECT_DIR",
    hookTarget: {
      kind: "owned-file",
      resolve: () => ownedHookFileIn({ homeVar: "COPILOT_HOME", homeDir: ".copilot" }),
      format: COPILOT_HOOK_FILE_FORMAT,
    },
  },
  grok: {
    hookArgument: "grok",
    displayName: "Grok",
    agent: "grok",
    keySourceTypes: ["grok_cli"],
    keySourceType: only("grok_cli"),
    sessionIdVar: "GROK_SESSION_ID",
    projectDirVar: "GROK_WORKSPACE_ROOT",
    hookTarget: {
      kind: "owned-file",
      resolve: () => ownedHookFileIn({ homeVar: "GROK_HOME", homeDir: ".grok" }),
      // Grok reads Claude Code's hook shape (ADR-192).
      format: CLAUDE_SHAPE_HOOK_FILE_FORMAT,
    },
  },
  pi: {
    hookArgument: "pi",
    displayName: "pi",
    agent: "pi",
    keySourceTypes: ["pi_cli"],
    keySourceType: only("pi_cli"),
    // pi has no hook table at all, so our telemetry extension is the seam
    // that runs the command. ADR-188 Decision 8.
    hookTarget: { kind: "plugin", resolve: () => piExtensionTarget() },
  },
} as const satisfies Record<string, SessionContextAgent>;

type AgentTable = typeof SESSION_CONTEXT_AGENTS;

/** An agent with a row in the table. */
export type SessionContextAgentId = keyof AgentTable;

/** The agents whose hook is a command in a hook file, rather than a plugin module. */
export type HookedTool = {
  [K in SessionContextAgentId]: AgentTable[K]["hookTarget"]["kind"] extends "plugin" ? never : K;
}[SessionContextAgentId];

/** The agents whose hook is a whole file of ours, in a folder the agent loads. */
export type OwnedHookFileTool = {
  [K in SessionContextAgentId]: AgentTable[K]["hookTarget"]["kind"] extends "owned-file"
    ? K
    : never;
}[SessionContextAgentId];

/** Whether the agent's hook is a whole file of ours rather than entries in one of the user's. */
export function hasOwnedHookFile(id: SessionContextAgentId): id is OwnedHookFileTool {
  return SESSION_CONTEXT_AGENTS[id].hookTarget.kind === "owned-file";
}

/** The format the agent reads its hook file of ours in, from its row. */
export function ownedHookFileFormat(id: OwnedHookFileTool): OwnedHookFileFormat {
  return SESSION_CONTEXT_AGENTS[id].hookTarget.format;
}

/**
 * The agent a wrapped command (`copilot`, `code`) launches, when that agent's
 * hook is a file of ours alone, so the wrapper may write it under the grant it
 * asks for. Null for an agent whose hook shares a user's file, or a plugin.
 */
export function ownedHookFileToolForCommand(command: string): OwnedHookFileTool | null {
  const sourceType = SOURCE_TYPE_BY_TOOL[command];
  const row = sourceType ? sessionContextAgentByKeySourceType(sourceType) : null;
  return row && hasOwnedHookFile(row.id) ? row.id : null;
}

/** Whether `slug` names an agent with a row in the table. */
export function isSessionContextAgentId(slug: string): slug is SessionContextAgentId {
  return Object.hasOwn(SESSION_CONTEXT_AGENTS, slug);
}

/**
 * The row for a tool argument or agent id, in any of its spellings
 * (`claude-code`, `claude_code`, `Claude-Code`). Null for an agent with no row.
 */
export function sessionContextAgentFor(
  tool: string,
): (SessionContextAgent & { id: SessionContextAgentId }) | null {
  const slug = tool.trim().toLowerCase().replace(/-/g, "_");
  if (!isSessionContextAgentId(slug)) return null;
  return { ...SESSION_CONTEXT_AGENTS[slug], id: slug };
}

/** The row whose personal key is cached under `sourceType`, or null. */
export function sessionContextAgentByKeySourceType(
  sourceType: string,
): (SessionContextAgent & { id: SessionContextAgentId }) | null {
  for (const [id, row] of Object.entries(SESSION_CONTEXT_AGENTS)) {
    const keySourceTypes: readonly string[] = row.keySourceTypes;
    if (keySourceTypes.includes(sourceType) && isSessionContextAgentId(id)) {
      return { ...row, id };
    }
  }
  return null;
}

/** Every agent's hook argument, for a message that lists the accepted ones. */
export function sessionContextHookArguments(): string[] {
  const rows: SessionContextAgent[] = Object.values(SESSION_CONTEXT_AGENTS);
  return rows.map((row) => row.hookArgument);
}
