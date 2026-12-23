import {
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
  endRule?: MonitorEndRule;
  schedule?: MonitorSchedule;
  dailyCapUsd?: number | null;
};

/** Handles the platform_update_monitor MCP tool: only what is sent changes. */
export async function handleUpdateMonitor(params: UpdateMonitorParams): Promise<MonitorToolResult> {
  const startsEnding =
    isConversationLevel(params.level) && params.query !== undefined && params.endRule === undefined;
  const defaults =
    params.evaluatorId !== undefined || startsEnding
      ? await readMonitorDefaults({
          level: params.level ?? "trace",
          evaluatorId: params.evaluatorId,
        })
      : null;
  const checkType = defaults?.evaluator?.checkType;
  const endRule = startsEnding ? defaults?.endRule : undefined;
  const monitor = await updateMonitor({
    ...params,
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
