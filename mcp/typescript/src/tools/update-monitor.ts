import {
  getMonitor,
  updateMonitor,
  type MonitorEndRule,
  type MonitorSchedule,
  type MonitorSummary,
} from "../langwatch-api-monitors.ts";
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

/** Handles the platform_update_monitor MCP tool: only what is sent changes. */
export async function handleUpdateMonitor(params: UpdateMonitorParams): Promise<MonitorToolResult> {
  const { evaluatorId, level, query } = params;
  const saved =
    level !== undefined || query !== undefined ? await getMonitor(params.id) : undefined;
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
    ].join("\n"),
  );
}
