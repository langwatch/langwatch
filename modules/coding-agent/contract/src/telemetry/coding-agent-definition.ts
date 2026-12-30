import { z } from "zod";

// Declarative agent definitions registered in index.ts; normalization engine
// folds them into shared vocabulary; nothing outside agents/ uses vendor literals.

/** The agents we can name. `unknown` is not a failure — it is an honest answer. */
export const codingAgentSchema = z.enum([
  "claude_code",
  "claude_cowork",
  "opencode",
  "codex",
  "gemini_cli",
  "copilot",
  "grok",
  "pi",
  "unknown",
]);

export type CodingAgent = z.infer<typeof codingAgentSchema>;

/**
 * The terminals a session can name to peers. `terminal.type` is a client string, so a peer only
 * ever sees one of these; `other` is an honest answer, and the set caps any list built from it.
 */
export const codingTerminalSchema = z.enum([
  "vscode",
  "cursor",
  "windsurf",
  "zed",
  "jetbrains",
  "iterm",
  "apple_terminal",
  "ghostty",
  "kitty",
  "alacritty",
  "wezterm",
  "warp",
  "tmux",
  "windows_terminal",
  "xterm",
  "other",
]);

export type CodingTerminal = z.infer<typeof codingTerminalSchema>;

/**
 * The canonical event kinds. Every agent's event name maps onto one of these, or
 * onto nothing (which is fine — an event we have no use for costs one lookup).
 */
export type CodingAgentEvent =
  | "user_prompt"
  | "assistant_response"
  | "api_request"
  | "api_response"
  | "api_error"
  | "api_refusal"
  | "retries_exhausted"
  | "rate_limit"
  | "tool_result"
  | "tool_decision"
  | "compaction"
  | "permission_mode_changed"
  | "skill_activated"
  | "mcp_server_connection"
  | "hook_execution_complete"
  | "at_mention"
  | "internal_error"
  | "session_created"
  /**
   * The LangWatch companion event: the session's repository, branch and
   * worktree identity, which no agent exports on its own telemetry.
   */
  | "session_context"
  | "session_idle"
  | "session_error"
  | "subtask_invoked"
  | "commit"
  /**
   * Time to first token, reported as its own event. Codex is the only agent
   * that spells TTFT this way (`codex.turn_ttft` with a `duration_ms`);
   * Claude Code carries it as an attribute on its llm_request span instead.
   */
  | "turn_ttft";

/** The canonical metric kinds, same idea as the event kinds. */
export type CodingAgentMetric =
  | "tool_call"
  | "lines_of_code"
  | "commit"
  | "pull_request"
  | "edit_decision"
  | "active_time"
  | "token_usage"
  | "cost_usage";

/**
 * Token buckets. Every agent spells these differently, and the distinction
 * that actually costs money (a cache READ is cheap, a cache WRITE costs more
 * than fresh input) is spelled differently by every one of them.
 */
export type TokenType = "input" | "output" | "cache_read" | "cache_creation" | "reasoning";

/**
 * The identity signal for one record, pre-lowercased by the engine so every
 * definition matches on the same normalized strings.
 */
export interface CodingAgentSignal {
  /** A span name, metric name, or event name — whichever we have. */
  name: string;
  /** Instrumentation scope name. */
  scope: string;
  /** Resource-level service.name. */
  service: string;
}

/**
 * Does any of the three signals say this needle? The shared match primitive:
 * a namespaced record name (`<needle>.`), or a scope / service that mentions
 * the needle anywhere.
 */
export function signalSays(signal: CodingAgentSignal, needle: string): boolean {
  return (
    signal.name.startsWith(`${needle}.`) ||
    signal.scope.includes(needle) ||
    signal.service.includes(needle)
  );
}

/**
 * One agent, declaratively. Pure data and pure predicates — never reads or
 * writes state, exercised only through the engine. Registration is ordered
 * (`CODING_AGENT_REGISTRY`): the first definition whose `matches` returns true wins.
 */
export interface CodingAgentDefinition {
  id: Exclude<CodingAgent, "unknown">;

  /** Identity predicate over the pre-lowercased signal. */
  matches(signal: CodingAgentSignal): boolean;

  /**
   * Name namespaces this agent prefixes onto its event/metric names, stripped
   * before vocabulary matching. Longest-first where one contains another.
   */
  namePrefixes: readonly string[];

  /**
   * The exact scopes this agent sends its records under, lowercase. Unlike `matches` it never
   * mistakes a library's own logger, such as `anthropic._base_client`, for the agent.
   */
  scopeNames?: readonly string[];

  /**
   * Vendor-specific event-name aliases (post-strip, dot-flattened) beyond the
   * standard vocabulary the engine owns.
   */
  eventAliases?: Readonly<Record<string, CodingAgentEvent>>;

  /** Vendor-specific metric aliases beyond the standard vocabulary. */
  metricAliases?: Readonly<Record<string, CodingAgentMetric>>;

  /**
   * If the agent encodes the tool name in its SPAN NAME rather than an
   * attribute, this resolves it; return null when the span is not a tool span.
   */
  extractToolNameFromSpanName?(spanName: string): string | null;

  /**
   * Span names this agent's session facts fold from. Names need not carry the
   * agent's namespace (codex's turn span is bare `session_task.turn`), so the
   * gate demands agent DETECTION too — Claude's self-namespaced names alone suffice.
   */
  sessionSpanNames?: readonly string[];

  /**
   * The session key off this agent's spans, for when the SHARED candidate
   * order reads the wrong attribute. Codex needs it: its turn span carries
   * the per-turn id under `gen_ai.conversation.id`, the session's under `thread.id`.
   */
  deriveSessionKeyFromSpan?(params: {
    name: string;
    attrs: Record<string, unknown>;
  }): string | null;

  /**
   * True when tool runs are reported only on LOG events (no tool span to fold
   * from), so the session fold counts them from `tool_result`. Codex is the
   * non-logsOnly case: its spans carry turn/token, its events the tools.
   */
  foldsToolRunsFromEvents?: boolean;

  /** Dispatch wrappers that re-enter the tool registry; exclude to avoid double-counting. */
  wrapperToolNames?: readonly string[];

  /** Logs without session id stamp are ambient process telemetry, not session activity. */
  logsRequireSessionKey?: boolean;

  /** Events-only telemetry: session fold gets model calls and tool runs from LOG events. */
  logsOnly?: boolean;

  /**
   * The log event's `input_tokens` already includes `cache_read_tokens`. The log-facts rule
   * restates it as fresh input, since the fold sums the buckets as disjoint (Claude's shape).
   */
  logInputIncludesCacheRead?: boolean;

  /** The log attribute carrying cost in micro-dollars; restated as `cost_usd` before the fold. */
  logCostUsdMicrosAttribute?: string;

  /**
   * For agents naming spans `{gen_ai.operation.name} {target}`: the operation behind each session
   * role. A span joins when its name's first word is declared here and its scope detects this
   * agent.
   */
  genAiOperations?: Readonly<Record<GenAiOperationRole, string>>;

  /** A span without the provider session key is not session activity: no trace-id fallback. */
  spansRequireSessionKey?: boolean;

  /**
   * Model calls arrive on spans only, never as log events: the per-call fact table takes this
   * agent's rows from its declared model-call spans. Agents that log their calls never set it, so
   * no call is written twice.
   */
  modelCallsOnSpansOnly?: boolean;

  /** Per-model-call attributes carrying the agent's AI units in nano units; first present wins. */
  nanoAiUnitAttributes?: readonly string[];

  /** The row's entrypoint (its surface) per source type the ingest-key receiver stamps. */
  surfaceBySourceType?: Readonly<Record<string, string>>;
}

/** The part a span plays in its session: the root, one model call, or one tool run. */
export type GenAiOperationRole = "session" | "modelCall" | "toolRun";

/**
 * Claude Code (CLI): namespaces under `claude_code.`, scope
 * `com.anthropic.claude_code.events` — the bare `anthropic` match catches
 * un-namespaced records. Registered AFTER claude_cowork, since cowork shares this runtime.
 */
export const claudeCodeAgent: CodingAgentDefinition = {
  id: "claude_code",
  matches: (signal) => signalSays(signal, "claude_code") || signal.scope.includes("anthropic"),
  namePrefixes: ["claude_code."],
  scopeNames: [
    "com.anthropic.claude_code",
    "com.anthropic.claude_code.events",
    "com.anthropic.claude_code.tracing",
  ],
};

// Claude Cowork (Claude desktop in VM) shares Claude Code's event vocabulary
// but has unique service.name; registered first to win scope over claude_code.
export const claudeCoworkAgent: CodingAgentDefinition = {
  id: "claude_cowork",
  matches: (signal) => signalSays(signal, "cowork"),
  namePrefixes: ["claude_cowork.", "cowork."],
  // Cowork exports events over the logs protocol; spans only via a beta
  // flag. The session fold folds its model calls and tool runs from events.
  logsOnly: true,
};

/**
 * GitHub Copilot CLI: namespaces under the ORG, not the product
 * (`github.copilot.`). Emits lifecycle events as SPAN EVENTS, not log
 * records; the aliases below fold them the same way if they ever arrive as logs.
 */
export const copilotAgent: CodingAgentDefinition = {
  id: "copilot",
  matches: (signal) => signalSays(signal, "copilot"),
  // Longest first: `github.copilot.` must strip before bare `copilot.`.
  namePrefixes: ["github.copilot.", "copilot."],
  scopeNames: ["github.copilot", "copilot-chat"],

  eventAliases: {
    session_compaction_complete: "compaction",
    skill_invoked: "skill_activated",
  },

  // ADR-039 §Extension: the root's usage is the rollup of its chat calls, so only chat counts.
  genAiOperations: { session: "invoke_agent", modelCall: "chat", toolRun: "execute_tool" },
  spansRequireSessionKey: true,
  modelCallsOnSpansOnly: true,
  // The canonicaliser lifts both surfaces' raw counts onto this one key.
  nanoAiUnitAttributes: ["metadata.copilot_nano_aiu"],
  surfaceBySourceType: { copilot_cli: "cli", copilot_vscode: "vscode" },
};
