import {
  createMonitor,
  toggleMonitor,
  getMonitorDefaults,
  type MonitorEndRule,
  type MonitorPrecondition,
  type MonitorQueryDefaults,
  type MonitorSchedule,
} from "../langwatch-api-monitors.ts";
import { LangWatchApiError } from "../langwatch-api.ts";
import { modelWarningLines } from "../model-warnings.ts";
import {
  monitorLevelLabel,
  monitorQueryLines,
  monitorRunLines,
  variableNames,
} from "./format-monitor.ts";

export type MonitorToolResult = {
  content: { type: "text"; text: string }[];
  isError?: boolean;
};

export type CreateMonitorParams = {
  name: string;
  evaluatorId: string;
  checkType?: string;
  executionMode?: "ON_MESSAGE" | "AS_GUARDRAIL" | "MANUALLY";
  level?: string;
  query?: string;
  endRule?: MonitorEndRule;
  schedule?: MonitorSchedule;
  sample?: number;
  dailyCapUsd?: number;
  evaluatorLabel?: string;
  preconditions?: MonitorPrecondition[];
  enabled?: boolean;
};

type QueryPlan = { query?: string; endRule?: MonitorEndRule; judges: string } | { refused: string };

export function isConversationLevel(level: string | undefined): boolean {
  return level === "conversation" || level === "thread";
}

export function monitorToolText(text: string): MonitorToolResult {
  return { content: [{ type: "text", text }] };
}

export function monitorToolError(message: string): MonitorToolResult {
  return { ...monitorToolText(`Error: ${message}`), isError: true };
}

/** Why the default query cannot be used, or undefined when it can. */
function reasonAgainst(defaults: MonitorQueryDefaults | null): string | undefined {
  if (!defaults?.isAvailable) {
    return "This project cannot save a query on an online evaluation yet";
  }
  const missing = defaults.evaluator?.missingVariables ?? [];
  if (missing.length === 0) return undefined;
  return `The evaluator reads ${variableNames(missing)}, which the default query does not select`;
}

/** The caller's own query, and what it judges in words. */
function planOwnQuery(query: string, ends: { endRule?: MonitorEndRule }): QueryPlan {
  const scope = /langwatch\.origin|\bOrigin\b/.test(query)
    ? ""
    : ", simulations and tests included. To judge application traffic only, add the origin condition of the examples";
  return { query, ...ends, judges: `what the query matches${scope}` };
}

/** A create the default query does not fit: as before at trace and thread, refused elsewhere. */
function planWithoutQuery(
  { level, endRule }: CreateMonitorParams,
  { reason, isAvailable }: { reason: string; isAvailable: boolean },
): QueryPlan {
  if (level !== "conversation" && level !== "batch") {
    return {
      ...(endRule ? { endRule } : {}),
      judges: `every trace, simulations and tests included. ${reason}`,
    };
  }
  const fix = isAvailable
    ? "Send query with a statement that selects them AS those names, and check it with platform_check_monitor_query."
    : "Use level trace, or thread for a conversation without a query.";
  return { refused: `${reason}. ${fix}` };
}

/** The query a create saves: the caller's, else the editor's default, application traffic only. */
function planQuery(params: CreateMonitorParams, defaults: MonitorQueryDefaults | null): QueryPlan {
  const { level, query, endRule } = params;
  if (level === "batch" && params.preconditions?.length) {
    return {
      refused: "preconditions are not read at batch level. Put the condition in the query instead.",
    };
  }
  if (level === "batch" && !params.schedule) {
    return {
      refused:
        'A batch runs on a schedule. Send schedule, such as { "cron": "0 9 * * 1", "timezone": "UTC" } for every Monday at 09:00.',
    };
  }
  const end = endRule ?? (isConversationLevel(level) ? defaults?.endRule : undefined);
  const ends = end ? { endRule: end } : {};
  if (query !== undefined) return planOwnQuery(query, ends);
  if ((params.executionMode ?? "ON_MESSAGE") !== "ON_MESSAGE") {
    return { ...(endRule ? { endRule } : {}), judges: "only what it is called with" };
  }
  const reason = reasonAgainst(defaults);
  if (reason !== undefined || !defaults) {
    return planWithoutQuery(params, {
      reason: reason ?? "",
      isAvailable: defaults?.isAvailable ?? false,
    });
  }
  return {
    query: defaults.query,
    ...ends,
    judges:
      "application traffic only; simulations, experiments and other tests are left out. Send query to choose other traffic",
  };
}

/** The defaults, or null from an older LangWatch or for a key that may create but not view. */
export async function readMonitorDefaults(params: {
  level: string;
  evaluatorId?: string;
}): Promise<MonitorQueryDefaults | null> {
  try {
    return await getMonitorDefaults(params);
  } catch (error) {
    const isAnswered =
      error instanceof LangWatchApiError &&
      (error.status === 403 || error.status === 404) &&
      error.code !== "evaluator_not_found";
    if (isAnswered) return null;
    throw error;
  }
}

/**
 * An older LangWatch reads no `enabled` on a create and starts it, so it is switched off after.
 * Answers undefined when that worked, else what to tell the agent: the monitor may be running.
 */
async function switchOff({ id, name }: { id: string; name: string }): Promise<string | undefined> {
  try {
    await toggleMonitor({ id, enabled: false });
    return undefined;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return `"${name}" was created (id: ${id}) but could not be switched off, so it may be running. Do not create it again. Call platform_update_monitor with id "${id}" and enabled false. ${reason}`;
  }
}

/** Handles the platform_create_monitor MCP tool. */
export async function handleCreateMonitor(params: CreateMonitorParams): Promise<MonitorToolResult> {
  const { query: _query, endRule: _endRule, ...rest } = params;
  const defaults = await readMonitorDefaults({
    level: params.level ?? "trace",
    evaluatorId: params.evaluatorId,
  });
  const checkType = params.checkType ?? defaults?.evaluator?.checkType;
  if (checkType === undefined) {
    return monitorToolError(
      "checkType is needed on this LangWatch: it could not be read from the evaluator.",
    );
  }
  const plan = planQuery(params, defaults);
  if ("refused" in plan) return monitorToolError(plan.refused);

  const { judges, ...fields } = plan;
  const monitor = await createMonitor({ ...rest, checkType, ...fields });
  const isStarted = params.enabled === false && monitor.enabled !== false;
  if (isStarted) {
    const failed = await switchOff(monitor);
    if (failed) return monitorToolError(failed);
    monitor.enabled = false;
  }
  return monitorToolText(
    [
      `Monitor "${monitor.name}" created (id: ${monitor.id}, type: ${monitor.checkType}).`,
      `- Level: ${monitorLevelLabel(monitor.level)}`,
      `- Judges: ${judges}.`,
      ...monitorRunLines(monitor),
      ...monitorQueryLines(monitor),
      ...(monitor.platformUrl ? [`- View: ${monitor.platformUrl}`] : []),
      ...(isStarted
        ? [
            "This LangWatch started it before it could be switched off, so it may have judged a few items.",
          ]
        : []),
      ...(monitor.enabled === false
        ? [
            `It is switched off. To start it, call platform_update_monitor with id "${monitor.id}" and enabled true.`,
          ]
        : []),
      `To be told when it fails, call platform_create_trigger with monitorId "${monitor.id}" and query "SELECT TraceId FROM evaluations WHERE EvaluatorId = '${monitor.id}' AND Passed = 0".`,
      ...modelWarningLines(monitor),
    ].join("\n"),
  );
}
