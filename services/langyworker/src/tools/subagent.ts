/**
 * The `subagent` tool: the thinker hands one task to an in-process child pi
 * session and reads back a short summary. Children are kept in a registry so
 * a repeated task goes to the child that already holds its context.
 */

import {
  DEFAULT_COMPACTION_SETTINGS,
  type ExtensionAPI,
  type InlineExtension,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { NOTIFY_TOOL_NAME, OFFER_NOTIFICATIONS_TOOL_NAME } from "./notify.js";
import { QUESTION_TOOL_NAME } from "./question.js";
import { SAY_TOOL_NAME } from "./say.js";
import type { TurnContext } from "./turn-context.js";

export const SUBAGENT_TOOL_NAME = "subagent";

/** A child never nests and never reaches the person by any channel: that is the thinker's job. */
export const SUBAGENT_DENIED_TOOL_NAMES: readonly string[] = [
  SUBAGENT_TOOL_NAME,
  SAY_TOOL_NAME,
  QUESTION_TOOL_NAME,
  NOTIFY_TOOL_NAME,
  OFFER_NOTIFICATIONS_TOOL_NAME,
];

/**
 * How many children one scope keeps, least recently used evicted first.
 * Provisional: the eviction rule (age, count or size) is an open owner question.
 */
export const SUBAGENT_REGISTRY_LIMIT = 8;

/** The longest summary the thinker reads back; a child asked for a short one rarely nears it. */
export const SUBAGENT_SUMMARY_MAX_CHARS = 6000;

/** How much of a child's last summary its registry row shows. */
export const SUBAGENT_PREVIEW_CHARS = 160;

// ---- compaction ---------------------------------------------------------

/**
 * Laze's default agent context window: a child compacts once its context
 * passes it, or 0.95 of a smaller model window, the owner's cap for Langy.
 * Why 350k: https://langwatch.ai/blog/context-tax-when-to-compact
 */
export const SUBAGENT_COMPACTION_THRESHOLD_TOKENS = 350_000;
export const SUBAGENT_CONTEXT_WINDOW_SHARE = 0.95;

/** The env var a test sets to make children compact early; unset in production. */
export const SUBAGENT_COMPACTION_THRESHOLD_ENV = "LANGY_SUBAGENT_COMPACTION_THRESHOLD_TOKENS";

/**
 * pi compacts when context passes contextWindow - reserveTokens, so the
 * reserve is the window minus the threshold, never below pi's own default.
 * keepRecentTokens only shrinks under a test threshold too low to keep pi's.
 */
export function subagentCompactionSettings({
  contextWindow,
  thresholdTokens = SUBAGENT_COMPACTION_THRESHOLD_TOKENS,
}: {
  contextWindow: number;
  thresholdTokens?: number;
}): { reserveTokens: number; keepRecentTokens: number } {
  const threshold = Math.min(
    thresholdTokens,
    Math.floor(contextWindow * SUBAGENT_CONTEXT_WINDOW_SHARE),
  );
  return {
    reserveTokens: Math.max(contextWindow - threshold, DEFAULT_COMPACTION_SETTINGS.reserveTokens),
    keepRecentTokens: Math.min(
      DEFAULT_COMPACTION_SETTINGS.keepRecentTokens,
      Math.floor(threshold / 2),
    ),
  };
}

/** The test threshold from the environment, or undefined when unset or not a positive integer. */
export function compactionThresholdFromEnv(env: NodeJS.ProcessEnv): number | undefined {
  const raw = env[SUBAGENT_COMPACTION_THRESHOLD_ENV]?.trim();
  if (!raw || !/^\d+$/.test(raw)) return undefined;
  const value = Number(raw);
  return value > 0 ? value : undefined;
}

// ---- registry -----------------------------------------------------------

/** Whose conversation a child serves: a person's private one, the team's, or a read-only one. */
export type SubagentVisibility = "private" | "team" | "read_only";

/** Who a turn acts for, as the registry keys it. */
export type SubagentPrincipal = {
  visibility: SubagentVisibility;
  projectId: string;
  userId: string;
  /** The team a team conversation belongs to. Langy's team conversations are the project's. */
  teamScopeId: string;
};

/**
 * What a child acts with for one task: the turn asking for it, never the turn
 * that started it. A reused team child serves whichever member is asking now.
 */
export type SubagentBinding = {
  principal: SubagentPrincipal;
  turnId: string | null;
  guided: boolean;
  signal?: AbortSignal | undefined;
};

/** One child pi session, as the tool drives it. */
export type SubagentChild = {
  /** Rebinds the child to `binding`, runs one task on its own history, returns its last reply. */
  run: (args: { prompt: string; binding: SubagentBinding }) => Promise<string>;
  /** How many times the child has compacted its context. */
  compactions: () => number;
  dispose: () => void;
};

export type SpawnSubagent = () => Promise<SubagentChild>;

/** A registry row as the thinker reads it. */
export type SubagentListing = {
  id: string;
  label: string;
  lastSummary: string;
  compactions: number;
};

/** A kept child and what the thinker last heard from it. */
export type SubagentRecord = {
  id: string;
  label: string;
  lastSummary: string;
  busy: boolean;
  child: SubagentChild;
};

/**
 * The visibility the worker's key role stands for (the control plane picks it
 * from the conversation's visibility). No role, from a control plane with no team
 * Langy, is private; an unknown role is read-only, sharing children with neither.
 */
export function subagentVisibilityOf(keyRole: string | undefined): SubagentVisibility {
  if (keyRole === "team") return "team";
  if (keyRole === "person" || !keyRole) return "private";
  return "read_only";
}

/**
 * The registry key. A team conversation's children are the team's, shared by
 * every member in the project, so no user and no credential is in the key;
 * a private or read-only conversation's children are its person's alone.
 */
export function subagentScope(principal: SubagentPrincipal): string {
  const { visibility, projectId, userId, teamScopeId } = principal;
  if (visibility === "team") return JSON.stringify(["team", teamScopeId, projectId]);
  return JSON.stringify([visibility, projectId, userId]);
}

/**
 * The principal of the turn this worker serves, from the env the manager spawned
 * it with. A team conversation's team is its project. A worker bound to no
 * project, or a private one bound to no user, gets no subagents at all.
 */
export function principalFromEnv(env: NodeJS.ProcessEnv): SubagentPrincipal {
  const projectId = env.LANGWATCH_PROJECT_ID?.trim() ?? "";
  const userId = env.LANGY_ACTOR_USER_ID?.trim() ?? "";
  const visibility = subagentVisibilityOf(env.LANGY_KEY_ROLE?.trim());
  if (!projectId || (visibility !== "team" && !userId)) {
    throw new Error("Subagents are off: this worker is bound to no project or person.");
  }
  return { visibility, projectId, userId, teamScopeId: projectId };
}

/**
 * Points a child's own turn context at the turn asking now, before it runs,
 * so its tools name that turn and follow its guided state. Its settled calls
 * start empty: the child's calls are its own, not the thinker's.
 */
export function bindChildTurn({
  childContext,
  binding,
}: {
  childContext: TurnContext;
  binding: SubagentBinding;
}): void {
  childContext.turnId = binding.turnId;
  childContext.guided = binding.guided;
  childContext.calls = [];
  childContext.continued = false;
}

/**
 * Children per scope, least recently used first. A Map keeps insertion order,
 * so touching a child re-inserts it at the end and the first key is the
 * eviction candidate.
 */
export class SubagentRegistry {
  private readonly scopes = new Map<string, Map<string, SubagentRecord>>();
  private issued = 0;

  constructor(private readonly limit: number = SUBAGENT_REGISTRY_LIMIT) {}

  /** Keeps a new child under the scope; least recently used idle ones over the limit go. */
  add({ scope, label, child }: { scope: string; label: string; child: SubagentChild }): string {
    const id = `sa-${++this.issued}`;
    const records = this.recordsOf(scope);
    records.set(id, { id, label, lastSummary: "", busy: false, child });
    this.evict({ records, keep: id });
    return id;
  }

  /** The child kept under this scope and id, marked most recently used; undefined across scopes. */
  find({ scope, id }: { scope: string; id: string }): SubagentRecord | undefined {
    const records = this.scopes.get(scope);
    const record = records?.get(id);
    if (!records || !record) return undefined;
    records.delete(id);
    records.set(id, record);
    return record;
  }

  /** The scope's children, most recently used first. */
  list({ scope }: { scope: string }): SubagentListing[] {
    const records = [...(this.scopes.get(scope)?.values() ?? [])].reverse();
    return records.map((record) => ({
      id: record.id,
      label: record.label,
      lastSummary: record.lastSummary,
      compactions: record.child.compactions(),
    }));
  }

  private recordsOf(scope: string): Map<string, SubagentRecord> {
    let records = this.scopes.get(scope);
    if (!records) {
      records = new Map();
      this.scopes.set(scope, records);
    }
    return records;
  }

  /** A busy child is never evicted mid-task; the scope runs over the limit until it settles. */
  private evict({ records, keep }: { records: Map<string, SubagentRecord>; keep: string }): void {
    // Deleting the entry being visited is safe in a Map's own iteration.
    for (const record of records.values()) {
      if (records.size <= this.limit) return;
      if (record.busy || record.id === keep) continue;
      records.delete(record.id);
      record.child.dispose();
    }
  }
}

// ---- the task -----------------------------------------------------------

export type SubagentParams = { task: string; brief: string; reuse_id?: string };

export type SubagentOutcome = {
  id: string;
  summary: string;
  registry: SubagentListing[];
};

/** Caps the summary so one verbose child cannot fill the thinker's context. */
export function boundSummary(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= SUBAGENT_SUMMARY_MAX_CHARS) return trimmed;
  return `${trimmed.slice(0, SUBAGENT_SUMMARY_MAX_CHARS)}\n[summary truncated]`;
}

function preview(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= SUBAGENT_PREVIEW_CHARS) return line;
  return `${line.slice(0, SUBAGENT_PREVIEW_CHARS)}...`;
}

/** The registry as the thinker reads it, so it can pick a child to reuse. */
export function renderRegistry(registry: readonly SubagentListing[]): string {
  if (registry.length === 0) return "No subagents to reuse.";
  const rows = registry.map((row) => {
    const compacted = row.compactions > 0 ? ` (compacted ${row.compactions}x)` : "";
    const last = row.lastSummary ? ` Last: ${row.lastSummary}` : "";
    return `- ${row.id}: ${row.label}.${compacted}${last}`;
  });
  return ["Subagents you can reuse (pass the id as reuse_id):", ...rows].join("\n");
}

export function renderSubagentResult(outcome: SubagentOutcome): string {
  const summary = outcome.summary || "(the subagent finished without a summary)";
  return [`Subagent ${outcome.id} finished:`, summary, "", renderRegistry(outcome.registry)].join(
    "\n",
  );
}

/**
 * Runs one task: a new child, or the kept child `reuse_id` names, which
 * resumes on its own history. A missing or busy child is refused with the
 * registry, so the model can pick another or start fresh.
 */
export async function runSubagentTask({
  registry,
  spawn,
  params,
  binding,
}: {
  registry: SubagentRegistry;
  spawn: SpawnSubagent;
  params: SubagentParams;
  binding: SubagentBinding;
}): Promise<SubagentOutcome> {
  const scope = subagentScope(binding.principal);
  const reuseId = params.reuse_id?.trim();
  let record: SubagentRecord | undefined;
  if (reuseId) {
    record = registry.find({ scope, id: reuseId });
    if (!record) {
      throw new Error(
        `No subagent ${reuseId} to reuse. Start a new one without reuse_id.\n` +
          renderRegistry(registry.list({ scope })),
      );
    }
    if (record.busy) {
      throw new Error(
        `Subagent ${reuseId} is still working on another task. ` +
          "Start a new one, or wait for its result.",
      );
    }
  } else {
    const child = await spawn();
    const id = registry.add({ scope, label: params.task.trim() || "subagent", child });
    record = registry.find({ scope, id });
    if (!record) throw new Error("the new subagent was not kept");
  }

  record.busy = true;
  try {
    const summary = boundSummary(await record.child.run({ prompt: composeBrief(params), binding }));
    record.lastSummary = preview(summary);
    return { id: record.id, summary, registry: registry.list({ scope }) };
  } finally {
    record.busy = false;
  }
}

/** The message a child reads: the brief, with the task named and the summary rule repeated. */
export function composeBrief({ task, brief }: SubagentParams): string {
  return [
    `Task: ${task.trim()}`,
    "",
    brief.trim(),
    "",
    "Finish with a short summary for the thinker: the answer first, then only the ids,",
    "paths and numbers it needs.",
  ].join("\n");
}

const subagentParams = Type.Object({
  task: Type.String({
    description:
      "A few words naming the job, shown in the list of subagents (e.g. 'read the orders export').",
  }),
  brief: Type.String({
    description:
      "Everything the subagent needs: the ask, the rules that apply, and the names, ids and " +
      "paths to use. It starts knowing only this brief (or, when reused, its own earlier " +
      "work). Say how short the summary should be.",
  }),
  reuse_id: Type.Optional(
    Type.String({
      description:
        "The id of a subagent from an earlier result to give this task to; it keeps what it " +
        "already read. Leave out to start a new one.",
    }),
  ),
});

/** The turn a subagent call belongs to, read at call time; throws when no principal is bound. */
export type CurrentSubagentTurn = () => Omit<SubagentBinding, "signal">;

export function createSubagentExtension({
  registry,
  spawn,
  currentTurn,
}: {
  registry: SubagentRegistry;
  spawn: SpawnSubagent;
  currentTurn: CurrentSubagentTurn;
}): InlineExtension {
  return {
    name: "langy-subagent",
    factory: (pi: ExtensionAPI) => {
      pi.registerTool({
        name: SUBAGENT_TOOL_NAME,
        label: "Subagent",
        description:
          "Hand one task to a subagent: a helper with your tools and your access, minus this " +
          "tool and every way of reaching the person. Use it for reading files or long " +
          "documents, querying LangWatch with the CLI, scanning traces or logs, commands " +
          "with long output, and drafting. It returns the subagent's short summary and the " +
          "list of subagents you can reuse; pass reuse_id to give a repeated or follow-up " +
          "task to the one that already did the groundwork.",
        parameters: subagentParams,
        async execute(_toolCallId, params, signal) {
          const outcome = await runSubagentTask({
            registry,
            spawn,
            params: {
              task: typeof params.task === "string" ? params.task : "",
              brief: typeof params.brief === "string" ? params.brief : "",
              ...(typeof params.reuse_id === "string" ? { reuse_id: params.reuse_id } : {}),
            },
            binding: { ...currentTurn(), signal },
          });
          return {
            content: [{ type: "text" as const, text: renderSubagentResult(outcome) }],
            details: { id: outcome.id, registry: outcome.registry },
          };
        },
      });
    },
  };
}
