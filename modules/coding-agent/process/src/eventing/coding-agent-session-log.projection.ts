import {
  type CodingAgentSessionBranchRepository,
  EVENTS_FOLD_TOOL_RUNS_AGENT_IDS,
  LOGS_ONLY_AGENT_IDS,
  WRAPPER_TOOL_NAMES_BY_AGENT_ID,
  normalizeEventName,
  SESSION_CONTEXT_ATTR,
  SESSION_CONTEXT_EVENT,
  SESSION_NAME_FACT_KEY,
  SESSION_PLACEHOLDER_NAME_FACT_KEY,
  SESSION_TITLE_FACT_KEY,
  SESSION_TITLE_FALLBACK_FACT_KEY,
  SUBAGENT_ID_ATTR,
  type SessionWorkingContext,
  toolDecisionOutcome,
} from "@langwatch/coding-agent-contract";

import {
  type CodingAgentSessionStateProjection,
  type CodingAgentSessionData,
  MAX_BRANCH_REPOSITORIES,
} from "./coding-agent-session-state.projection.ts";

const CLAUDE = {
  EVENT: {
    USER_PROMPT: "user_prompt",
    ASSISTANT_RESPONSE: "assistant_response",
    API_REQUEST: "api_request",
    API_RESPONSE: "api_response",
    TOOL_RESULT: "tool_result",
    TOOL_DECISION: "tool_decision",
    API_ERROR: "api_error",
    RETRIES_EXHAUSTED: "retries_exhausted",
    RATE_LIMIT: "rate_limit",
    REFUSAL: "api_refusal",
    COMPACTION: "compaction",
    PERMISSION_MODE: "permission_mode_changed",
    SKILL_ACTIVATED: "skill_activated",
    MCP_CONNECTION: "mcp_server_connection",
    HOOK_COMPLETE: "hook_execution_complete",
    AT_MENTION: "at_mention",
    INTERNAL_ERROR: "internal_error",
  },
} as const;
const CODEX = { EVENT: { TURN_TTFT: "turn_ttft" } } as const;
const LANGWATCH = {
  EVENT: { SESSION_CONTEXT: SESSION_CONTEXT_EVENT },
  ATTR: {
    ...SESSION_CONTEXT_ATTR,
    TITLE: SESSION_TITLE_FACT_KEY,
    TITLE_FALLBACK: SESSION_TITLE_FALLBACK_FACT_KEY,
    NAME: SESSION_NAME_FACT_KEY,
    PLACEHOLDER_NAME: SESSION_PLACEHOLDER_NAME_FACT_KEY,
  },
} as const;
const RATE_LIMIT_STATUS = "429";

interface CodingAgentSessionLogProjectionInput {
  state: CodingAgentSessionData;
  attributes: Record<string, unknown>;
  agent?: string;
  occurredAtMs?: number;
  /**
   * The working context the contribution was stamped with, or null. A
   * logs-only agent's `api_request` IS its model call, so that is where its
   * tokens and cost are charged; no other record charges anything.
   */
  context?: SessionWorkingContext | null;
}

/** The repository a declaration names, each field falling back to the session's. */
type DeclaredRepository = Pick<
  CodingAgentSessionData,
  "repositoryHost" | "repositoryOwner" | "repositoryName"
>;

/** What one log record's fold reads: the identity-stamped state and the record itself. */
type LogFoldStep = {
  base: CodingAgentSessionData;
  attrs: CodingAgentSessionLogProjectionInput["attributes"];
  agent?: string;
  isLogsOnly?: boolean;
  occurredAtMs?: number;
  context?: SessionWorkingContext | null;
};

/** Deterministically projects one normalized log contribution into session state. */
export class CodingAgentSessionLogProjection {
  private constructor(private readonly stateProjection: CodingAgentSessionStateProjection) {}

  static create(deps: {
    stateProjection: CodingAgentSessionStateProjection;
  }): CodingAgentSessionLogProjection {
    return new CodingAgentSessionLogProjection(deps.stateProjection);
  }

  applyLogToCodingAgentSession({
    state,
    attributes,
    agent,
    occurredAtMs,
    context = null,
  }: CodingAgentSessionLogProjectionInput): CodingAgentSessionData {
    const attrs = attributes;
    // Membership rides the registry (`logsOnly` on the definition), so adding
    // an events-only agent touches agents/ only. String-typed at this seam
    // because the contribution schema is a wire string, not the union.
    const isLogsOnly = agent !== undefined && LOGS_ONLY_AGENT_IDS.has(agent);
    // Normalize the agent's spelling into one vocabulary before matching. Claude
    // Code and Codex namespace their event names (`claude_code.tool_result`,
    // `codex.tool_result`); opencode sends a bare `tool_result` and dots its
    // session events (`session.created`). Matching the raw string would have meant
    // three switch statements that drift apart.
    const event = normalizeEventName(this.stateProjection.coerceString(attrs["event.name"]));
    if (event === null) return state;

    // A launcher's name (OTEL_RESOURCE_ATTRIBUTES) rides every record and names
    // an unnamed session; only the context record renames, so a harness rename
    // is never undone by the next record that still carries the launcher's name.
    const identified = this.stateProjection.withIdentity(state, attrs);
    const base =
      event === LANGWATCH.EVENT.SESSION_CONTEXT || identified.titleSource === "name"
        ? identified
        : this.stateProjection.withTitle({
            state: identified,
            value: this.stateProjection.coerceString(attrs[LANGWATCH.ATTR.NAME]),
            source: "name",
          });

    switch (event) {
      case CLAUDE.EVENT.USER_PROMPT:
        return this.foldUserPrompt({ base, attrs });

      case CLAUDE.EVENT.ASSISTANT_RESPONSE:
        return {
          ...base,
          responseChars: base.responseChars + this.stateProjection.number(attrs.response_length),
        };

      case CLAUDE.EVENT.API_REQUEST:
        return this.foldApiRequest({ base, attrs, isLogsOnly, context });

      case CLAUDE.EVENT.API_RESPONSE:
        // The generated conversation title, already parsed out of the response
        // body by the dispatcher. Last non-empty wins within its rank: the
        // agent regenerates the title as the conversation turns, and the
        // newest one describes it — but it never replaces the session's own
        // name.
        return this.stateProjection.withTitle({
          state: base,
          value: this.stateProjection.coerceString(attrs[LANGWATCH.ATTR.TITLE]),
          source: "generated",
        });

      case LANGWATCH.EVENT.SESSION_CONTEXT:
        return this.foldSessionContext({ base, attrs, agent });

      case CLAUDE.EVENT.TOOL_RESULT:
        return this.foldToolResult({ base, attrs, agent, occurredAtMs });

      case CLAUDE.EVENT.TOOL_DECISION:
        return this.foldToolDecision({ base, attrs });

      case CLAUDE.EVENT.API_ERROR:
        return {
          ...base,
          apiErrors: base.apiErrors + 1,
          rateLimited:
            base.rateLimited +
            (this.stateProjection.coerceScalarString(attrs.status_code) === RATE_LIMIT_STATUS
              ? 1
              : 0),
        };

      case CLAUDE.EVENT.RETRIES_EXHAUSTED:
        return {
          ...base,
          retriesExhausted: base.retriesExhausted + 1,
          // Wall-clock burned on attempts that produced nothing.
          retryMs: base.retryMs + this.stateProjection.number(attrs.total_retry_duration_ms),
        };

      case CLAUDE.EVENT.RATE_LIMIT:
        // The agent SAYING it was throttled, kept apart from `rateLimited`
        // (inferred from 429 api_errors): this event also fires on warnings and
        // status updates, so the two counters answer different questions.
        return { ...base, rateLimitEvents: base.rateLimitEvents + 1 };

      case CLAUDE.EVENT.REFUSAL:
        return this.foldRefusal({ base, attrs });

      case CLAUDE.EVENT.COMPACTION:
        return {
          ...base,
          compactions: base.compactions + 1,
          compactionTokensBefore:
            base.compactionTokensBefore + this.stateProjection.number(attrs.pre_tokens),
          compactionTokensAfter:
            base.compactionTokensAfter + this.stateProjection.number(attrs.post_tokens),
          // A manual /compact and an auto-compaction tell different stories
          // about the session; "unknown" is the honest bucket for telemetry
          // that predates the trigger attribute.
          compactionTriggers: this.stateProjection.incrementCounter(
            base.compactionTriggers,
            this.stateProjection.coerceString(attrs.trigger) ?? "unknown",
          ),
        };

      case CLAUDE.EVENT.PERMISSION_MODE:
        return this.foldPermissionMode({ base, attrs });

      case CLAUDE.EVENT.SKILL_ACTIVATED:
        return this.foldSkillActivated({ base, attrs });

      case CLAUDE.EVENT.MCP_CONNECTION:
        return this.foldMcpConnection({ base, attrs });

      case CLAUDE.EVENT.HOOK_COMPLETE:
        // The safeguards that actually FIRED: a hook that returned a blocking
        // decision stopped the agent doing something.
        return {
          ...base,
          hooksBlocked: base.hooksBlocked + this.stateProjection.number(attrs.num_blocking),
          hooksCancelled: base.hooksCancelled + this.stateProjection.number(attrs.num_cancelled),
          hookMs: base.hookMs + this.stateProjection.number(attrs.total_duration_ms),
        };

      case CLAUDE.EVENT.AT_MENTION:
        return { ...base, atMentions: base.atMentions + 1 };

      case CODEX.EVENT.TURN_TTFT:
        return this.foldTurnTtft({ base, attrs });

      case CLAUDE.EVENT.INTERNAL_ERROR:
        return { ...base, internalErrors: base.internalErrors + 1 };

      default:
        return base;
    }
  }

  private foldUserPrompt({ base, attrs }: LogFoldStep): CodingAgentSessionData {
    const command = this.stateProjection.coerceString(attrs.command_name);
    return {
      // The first prompt names an unnamed session; the generated title
      // (API_RESPONSE below) and the session's own name replace it.
      ...this.stateProjection.withTitle({
        state: base,
        value: this.stateProjection.coerceString(attrs[LANGWATCH.ATTR.TITLE_FALLBACK]),
        source: "prompt",
      }),
      prompts: base.prompts + 1,
      // The length, never the text.
      promptChars: base.promptChars + this.stateProjection.number(attrs.prompt_length),
      slashCommands:
        command !== null
          ? this.stateProjection.addToBoundedSet(base.slashCommands, command)
          : base.slashCommands,
    };
  }

  private foldApiRequest({
    base,
    attrs,
    isLogsOnly,
    context = null,
  }: LogFoldStep): CodingAgentSessionData {
    // What the agent says it was billed, kept NEXT TO the computed cost
    // rather than as it. The two disagreeing is a signal, not noise: the
    // reported figure caught the registry pricing hour-long cache writes
    // short-lived, and the computed one caught the agent still billing a
    // model at a withdrawn price. Neither is trusted alone.
    const reported = this.stateProjection.number(attrs.cost_usd);
    const withReported = {
      ...base,
      agentReportedCostUsd: base.agentReportedCostUsd + reported,
    };
    // For a logs-only agent this event IS the model call — the same facts
    // the llm_request span carries for Claude Code fold from here instead —
    // and with no token-bearing span to compute from, the reported figure
    // is also the session's cost.
    return isLogsOnly
      ? this.stateProjection.chargeContextUsage({
          before: withReported,
          after: this.stateProjection.foldModelCall({
            state: { ...withReported, costUsd: withReported.costUsd + reported },
            attrs,
            fallbackDurationMs: 0,
          }),
          context,
        })
      : withReported;
  }

  /**
   * Older hooks posted claude's placeholder (`langwatch-81`) as the session's name,
   * which outranks every title. A record naming the placeholder takes it off a row
   * still titled exactly that, so the record's title and later ones can land.
   */
  private withoutPlaceholderName({ base, attrs }: LogFoldStep): CodingAgentSessionData {
    const placeholder = this.stateProjection.coerceString(attrs[LANGWATCH.ATTR.PLACEHOLDER_NAME]);
    if (placeholder === null) return base;
    if (base.titleSource !== "name" || base.title?.trim() !== placeholder.trim()) return base;
    return { ...base, title: null, titleSource: null };
  }

  private foldSessionContext({ base, attrs, agent }: LogFoldStep): CodingAgentSessionData {
    // Everything here is present tense, last write wins: the row answers
    // where a resumed session is NOW, even across branches, worktrees and
    // repositories. Per-branch history lives on the fact rows instead, so
    // every branch the session passed through also joins the set: it
    // still drove the branch it left, and the pull request opened there.
    const branch = this.stateProjection.coerceString(attrs[LANGWATCH.ATTR.BRANCH]);
    // A subagent's declaration names where that subagent works, not where the session is: the
    // branch joins the set with only the repository it named (none, unknown), and the row stays.
    if (this.stateProjection.coerceString(attrs[SUBAGENT_ID_ATTR])) {
      const named = this.declaredRepository({ base: null, attrs });
      return branch === null
        ? base
        : {
            ...base,
            gitBranches: this.stateProjection.addToBoundedSet(base.gitBranches, branch),
            gitBranchRepositories: this.withBranchRepository({ base, branch, repository: named }),
          };
    }
    // The main thread's names where the session is now: a fact it leaves out stays as it was.
    const repository = this.declaredRepository({ base, attrs });
    const placed: CodingAgentSessionData = {
      ...base,
      ...repository,
      agent: base.agent ?? agent ?? null,
      gitWorktree:
        this.stateProjection.coerceString(attrs[LANGWATCH.ATTR.WORKTREE]) ?? base.gitWorktree,
      gitBranch: branch ?? base.gitBranch,
      gitBranches:
        branch !== null
          ? this.stateProjection.addToBoundedSet(base.gitBranches, branch)
          : base.gitBranches,
      gitBranchRepositories:
        branch !== null
          ? this.withBranchRepository({ base, branch, repository })
          : (base.gitBranchRepositories ?? []),
    };
    // The context title is codex's prompt-derived name and fills an empty row only. The session
    // NAME is what the harness holds (claude's --name, codex's thread name); the newest replaces
    // the title. Titles go after the place, so a placeholder is told by this record's folder.
    return this.stateProjection.withTitle({
      state: this.stateProjection.withTitle({
        state: this.withoutPlaceholderName({ base: placed, attrs }),
        value: this.stateProjection.coerceString(attrs[LANGWATCH.ATTR.TITLE]),
        source: "prompt",
      }),
      value: this.stateProjection.coerceString(attrs[LANGWATCH.ATTR.NAME]),
      source: "name",
    });
  }

  /** The record's repository facts; a missing one is the base's, or null with no base. */
  private declaredRepository({
    base,
    attrs,
  }: {
    base: CodingAgentSessionData | null;
    attrs: LogFoldStep["attrs"];
  }): DeclaredRepository {
    const declared = (key: string): string | null => this.stateProjection.coerceString(attrs[key]);
    return {
      repositoryHost: declared(LANGWATCH.ATTR.REPOSITORY_HOST) ?? base?.repositoryHost ?? null,
      repositoryOwner: declared(LANGWATCH.ATTR.REPOSITORY_OWNER) ?? base?.repositoryOwner ?? null,
      repositoryName: declared(LANGWATCH.ATTR.REPOSITORY_NAME) ?? base?.repositoryName ?? null,
    };
  }

  /** A branch with no known repository keeps an unknown one; readers give it the session's. */
  private withBranchRepository({
    base,
    branch,
    repository,
  }: {
    base: CodingAgentSessionData;
    branch: string;
    repository: DeclaredRepository;
  }): CodingAgentSessionBranchRepository[] {
    const known = repository.repositoryOwner !== null && repository.repositoryName !== null;
    return this.stateProjection.addBranchRepository(
      this.pairsKeepingUnpairedNames(base),
      {
        repositoryHost: known ? (repository.repositoryHost ?? "") : "",
        repositoryOwner: known ? (repository.repositoryOwner ?? "") : "",
        repositoryName: known ? (repository.repositoryName ?? "") : "",
        branch,
      },
      base.gitBranch === null ? base.gitBranches : [...base.gitBranches, base.gitBranch],
    );
  }

  /**
   * Names with no pair (cached before 00149, re-folded by an older image, declared with no
   * repository) keep an unknown repository before a new pair can cover them. Never the
   * session's: it may have moved, or the name may be a subagent's (pull-request-linkage.feature).
   */
  private pairsKeepingUnpairedNames(
    base: CodingAgentSessionData,
  ): CodingAgentSessionBranchRepository[] {
    const pairs = base.gitBranchRepositories ?? [];
    const paired = new Set(pairs.map((entry) => entry.branch));
    // Only free room: an unknown name never evicts a declared pair (readers already give it the
    // session's repository).
    const unpaired = base.gitBranches
      .filter((branch) => !paired.has(branch))
      .slice(0, Math.max(0, MAX_BRANCH_REPOSITORIES - pairs.length))
      .map((branch) => ({ repositoryHost: "", repositoryOwner: "", repositoryName: "", branch }));
    return [...pairs, ...unpaired];
  }

  private foldToolResult({
    base,
    attrs,
    agent,
    occurredAtMs,
  }: LogFoldStep): CodingAgentSessionData {
    const errorType = this.stateProjection.coerceString(attrs.error_type);
    const withBytes = {
      ...base,
      // Bytes of tool OUTPUT fed back into the context — the usual cause of a
      // session bloating its way into a compaction.
      toolResultBytes:
        base.toolResultBytes + this.stateProjection.number(attrs.tool_result_size_bytes),
      toolInputBytes:
        base.toolInputBytes + this.stateProjection.number(attrs.tool_input_size_bytes),
      errorTypes:
        errorType !== null && this.stateProjection.isFalse(attrs.success)
          ? this.stateProjection.incrementCounter(base.errorTypes, errorType)
          : base.errorTypes,
    };
    // A wrapper tool (codex's code-mode `exec`) carries OTHER dispatches:
    // each tool the script inside it invokes re-enters the agent's
    // registry and reports its own result event, so counting the wrapper
    // too would count every carried command twice. Its bytes still fold —
    // it is the run that is declined, not the record.
    const wrapperNames =
      agent !== undefined ? WRAPPER_TOOL_NAMES_BY_AGENT_ID.get(agent) : undefined;
    const wrapped =
      wrapperNames?.has(this.stateProjection.coerceString(attrs.tool_name) ?? "") === true;
    // For an agent whose tool runs live on events — every logs-only agent,
    // and codex, which has no tool span — this event IS the tool run:
    // name, duration, outcome, which span-bearing agents fold from the
    // tool span instead.
    return !wrapped && agent !== undefined && EVENTS_FOLD_TOOL_RUNS_AGENT_IDS.has(agent)
      ? this.stateProjection.foldToolInvocation(withBytes, {
          attrs,
          failed: this.stateProjection.isFalse(attrs.success),
          toolMs: this.stateProjection.number(attrs.duration_ms),
          startedAtMs: occurredAtMs ?? 0,
        })
      : withBytes;
  }

  private foldToolDecision({ base, attrs }: LogFoldStep): CodingAgentSessionData {
    // Each agent spells its decisions differently; toolDecisionOutcome reads them all.
    const outcome = toolDecisionOutcome({
      decision: this.stateProjection.coerceString(attrs.decision),
      source: this.stateProjection.coerceString(attrs.source),
    });
    // A REDIRECT (the human answered instead of approving) is not a refusal, so
    // it counts as neither. An ABORT (they walked away) is a different act from
    // a refusal, and NONE is a tool that broke: counting them as failures would
    // report the human's judgement as the agent's fault.
    if (outcome !== "denied" && outcome !== "aborted") return base;
    return outcome === "aborted"
      ? { ...base, toolsAborted: base.toolsAborted + 1 }
      : { ...base, toolsDenied: base.toolsDenied + 1 };
  }

  private foldRefusal({ base, attrs }: LogFoldStep): CodingAgentSessionData {
    // A server-side fallback hop already retried on another model, so the user
    // never saw that refusal. Counting it would overstate how often the agent
    // actually refused the human.
    if (this.stateProjection.coerceScalarString(attrs.server_fallback_hop) === "true") return base;
    const category = this.stateProjection.coerceString(attrs.category);
    return {
      ...base,
      refusals: base.refusals + 1,
      refusalCategories:
        category !== null
          ? this.stateProjection.addToBoundedSet(base.refusalCategories, category)
          : base.refusalCategories,
    };
  }

  private foldPermissionMode({ base, attrs }: LogFoldStep): CodingAgentSessionData {
    const mode = this.stateProjection.coerceString(attrs.to_mode);
    return {
      ...base,
      permissionMode: mode ?? base.permissionMode,
      // Every widening of what the agent is allowed to do is worth auditing.
      permissionChanges: base.permissionChanges + 1,
    };
  }

  private foldSkillActivated({ base, attrs }: LogFoldStep): CodingAgentSessionData {
    const skill = this.stateProjection.coerceString(attrs["skill.name"]);
    return skill !== null
      ? { ...base, skills: this.stateProjection.addToBoundedSet(base.skills, skill) }
      : base;
  }

  private foldMcpConnection({ base, attrs }: LogFoldStep): CodingAgentSessionData {
    const server =
      this.stateProjection.coerceString(attrs.server_name) ??
      this.stateProjection.coerceString(attrs["plugin.name"]);
    return server !== null
      ? { ...base, mcpServers: this.stateProjection.addToBoundedSet(base.mcpServers, server) }
      : base;
  }

  private foldTurnTtft({ base, attrs }: LogFoldStep): CodingAgentSessionData {
    // Codex reports TTFT as its own event; claude carries it on the
    // llm_request span. Both land in the same sum + count, and a zero is
    // "not measured", never a sample.
    const ttftMs = this.stateProjection.number(attrs.duration_ms);
    return ttftMs > 0
      ? {
          ...base,
          ttftMsTotal: base.ttftMsTotal + ttftMs,
          ttftSamples: base.ttftSamples + 1,
        }
      : base;
  }
}
