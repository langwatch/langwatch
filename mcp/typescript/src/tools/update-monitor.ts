import {
  getMonitor,
  updateMonitor,
  type MonitorEndRule,
  type MonitorPrecondition,
  type MonitorSchedule,
  type MonitorSummary,
} from "../langwatch-api-monitors.ts";
import { LangWatchApiError } from "../langwatch-api.ts";
import { modelWarningLines } from "../model-warnings.ts";
import {
  isConversationLevel,
  monitorToolError,
  monitorToolText,
  type MonitorToolResult,
  readMonitorDefaults,
} from "./create-monitor.ts";
import { monitorLevelLabel, monitorQueryLines, monitorRunLines } from "./format-monitor.ts";

export type UpdateMonitorParams = {
  id: string;
  name?: string;
  enabled?: boolean;
  executionMode?: string;
  sample?: number;
  evaluatorId?: string;
  checkType?: string;
  evaluatorLabel?: string | null;
  level?: string;
  query?: string;
  endRule?: MonitorEndRule | null;
  schedule?: MonitorSchedule | null;
  dailyCapUsd?: number | null;
  preconditions?: MonitorPrecondition[];
};

/** Whether a conversation evaluation would be saved with a query and no end, so never judged. */
function needsEndRule(params: UpdateMonitorParams, saved: MonitorSummary): boolean {
  const { level, query, endRule } = params;
  if (endRule !== undefined || saved.endRule) return false;
  // A new level drops the saved idle timeout; a new query alone keeps it.
  if (level === undefined && saved.threadIdleTimeout) return false;
  return isConversationLevel(level ?? saved.level) && Boolean(query ?? saved.query);
}

/** A saved end rule or schedule is cleared where a new level takes none. */
function clearedFields(
  { level, endRule, schedule }: UpdateMonitorParams,
  saved: MonitorSummary,
): { endRule?: null; schedule?: null } {
  if (level === undefined) return {};
  const clearsEnd = !isConversationLevel(level) && endRule === undefined && saved.endRule;
  const clearsSchedule = level !== "batch" && schedule === undefined && saved.schedule;
  return {
    ...(clearsEnd ? { endRule: null } : {}),
    ...(clearsSchedule ? { schedule: null } : {}),
  };
}

const PERMISSION_CODES = ["permission_denied", "project_permission_denied", "forbidden"];

/** Whether the key may not read the monitor, which is its own permission beside updating. */
function isReadRefused(error: unknown): boolean {
  if (!(error instanceof LangWatchApiError) || error.status !== 403) return false;
  if (error.keyDropped) return false;
  return error.code === undefined || PERMISSION_CODES.includes(error.code);
}

/** The saved monitor, or why it cannot be read; any other failure is thrown. */
async function readSaved(id: string): Promise<{ saved?: MonitorSummary; refused?: string }> {
  try {
    return { saved: await getMonitor(id) };
  } catch (error) {
    if (!isReadRefused(error)) throw error;
    return {
      refused:
        "A change of level, query or preconditions reads the saved monitor first, so the API key needs " +
        "evaluations:view as well as evaluations:update. Nothing was changed.",
    };
  }
}

/** The saved monitor when the change depends on it, or why the change cannot be made. */
async function readForUpdate(
  params: UpdateMonitorParams,
): Promise<{ saved?: MonitorSummary; refused?: string }> {
  const { id, level, query, preconditions } = params;
  const hasConditions = Boolean(preconditions?.length);
  if (level === undefined && query === undefined && !hasConditions) return {};
  const read = await readSaved(id);
  if (hasConditions && (level ?? read.saved?.level) === "batch") {
    return {
      refused: "preconditions are not read at batch level. Put the condition in the query instead.",
    };
  }
  return read;
}

/** Handles the platform_update_monitor MCP tool: only what is sent changes. */
export async function handleUpdateMonitor(params: UpdateMonitorParams): Promise<MonitorToolResult> {
  const { evaluatorId, level } = params;
  const { saved, refused } = await readForUpdate(params);
  if (refused) return monitorToolError(refused);
  const needsEnd = saved !== undefined && needsEndRule(params, saved);
  const defaults =
    evaluatorId !== undefined || needsEnd
      ? await readMonitorDefaults({ level: level ?? saved?.level ?? "trace", evaluatorId })
      : null;
  const readCheckType = evaluatorId === undefined ? undefined : defaults?.evaluator?.checkType;
  const checkType = params.checkType ?? readCheckType;
  if (evaluatorId !== undefined && checkType === undefined) {
    return monitorToolError(
      "checkType is needed on this LangWatch: it could not be read from the evaluator.",
    );
  }
  const endRule = needsEnd ? defaults?.endRule : undefined;
  const monitor = await updateMonitor({
    ...params,
    ...(saved ? clearedFields(params, saved) : {}),
    ...(checkType ? { checkType } : {}),
    ...(endRule ? { endRule } : {}),
  });
  return monitorToolText(
    [
      `Monitor "${monitor.name}" updated (${monitor.enabled ? "enabled" : "disabled"}).`,
      ...(monitor.level ? [`- Level: ${monitorLevelLabel(monitor.level)}`] : []),
      ...monitorRunLines(monitor),
      ...monitorQueryLines(monitor),
      ...modelWarningLines(monitor),
    ].join("\n"),
  );
}
