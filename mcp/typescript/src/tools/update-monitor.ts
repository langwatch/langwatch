import {
  getMonitor,
  updateMonitor,
  type MonitorEndRule,
  type MonitorSchedule,
} from "../langwatch-api-monitors.ts";
import {
  isConversationLevel,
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
  evaluatorLabel?: string | null;
  level?: string;
  query?: string;
  endRule?: MonitorEndRule | null;
  schedule?: MonitorSchedule | null;
  dailyCapUsd?: number | null;
};

/**
 * What a new level changes besides itself: the default end rule where a queried conversation has
 * none saved, and a saved end rule or schedule cleared where the level takes none.
 */
async function levelFields(
  params: UpdateMonitorParams,
): Promise<{ needsEndRule: boolean; cleared: { endRule?: null; schedule?: null } }> {
  const { level, endRule, schedule } = params;
  if (level === undefined) return { needsEndRule: false, cleared: {} };
  const saved = await getMonitor(params.id);
  const isConversation = isConversationLevel(level);
  const isQueried = Boolean(params.query ?? saved.query);
  return {
    needsEndRule: isConversation && isQueried && endRule === undefined && !saved.endRule,
    cleared: {
      ...(!isConversation && endRule === undefined && saved.endRule ? { endRule: null } : {}),
      ...(level !== "batch" && schedule === undefined && saved.schedule ? { schedule: null } : {}),
    },
  };
}

/** Handles the platform_update_monitor MCP tool: only what is sent changes. */
export async function handleUpdateMonitor(params: UpdateMonitorParams): Promise<MonitorToolResult> {
  const { needsEndRule, cleared } = await levelFields(params);
  const defaults =
    params.evaluatorId !== undefined || needsEndRule
      ? await readMonitorDefaults({
          level: params.level ?? "trace",
          evaluatorId: params.evaluatorId,
        })
      : null;
  const checkType = params.evaluatorId === undefined ? undefined : defaults?.evaluator?.checkType;
  const endRule = needsEndRule ? defaults?.endRule : undefined;
  const monitor = await updateMonitor({
    ...params,
    ...cleared,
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
