import type { MonitorQueryFields } from "../langwatch-api-monitors.ts";

/** The level in the editor's words: the API still answers a conversation as `thread`. */
export function monitorLevelLabel(level: string): string {
  return level === "thread" ? "conversation" : level;
}

export function variableNames(names: readonly string[]): string {
  return names.map((name) => `{{${name}}}`).join(", ");
}

function endLabels(rule: NonNullable<MonitorQueryFields["endRule"]>): string[] {
  const minutes = rule.quietMinutes === 1 ? "minute" : "minutes";
  return [
    rule.onEndedAttribute ? "on langwatch.conversation.ended" : null,
    rule.alsoEndsWhen ? `when ${rule.alsoEndsWhen}` : null,
    rule.quietMinutes ? `after ${rule.quietMinutes} ${minutes} with no new trace` : null,
  ].filter((label) => label !== null);
}

/** Whether it runs, on how much of what it matches, and with which evaluator. */
export function monitorRunLines(monitor: {
  enabled?: boolean;
  sample?: number;
  evaluatorId?: string | null;
}): string[] {
  const { enabled, sample, evaluatorId } = monitor;
  return [
    ...(enabled === undefined ? [] : [`- Status: ${enabled ? "enabled" : "disabled"}`]),
    ...(sample === undefined ? [] : [`- Sample: ${Math.round(sample * 100)}%`]),
    ...(evaluatorId ? [`- Evaluator: ${evaluatorId}`] : []),
  ];
}

/** One line for each query field that is set, the query last. */
export function monitorQueryLines(monitor: MonitorQueryFields): string[] {
  const { endRule, schedule, query } = monitor;
  const ends = endRule ? endLabels(endRule) : [];
  const window = schedule?.windowDays ? `, over the last ${schedule.windowDays} days` : "";
  return [
    ...(monitor.evaluatorLabel ? [`- Evaluator version: ${monitor.evaluatorLabel}`] : []),
    ...(ends.length > 0 ? [`- Conversation ends: ${ends.join(", or ")}`] : []),
    ...(schedule ? [`- Schedule: ${schedule.cron} (${schedule.timezone})${window}`] : []),
    ...(monitor.dailyCapUsd ? [`- Daily cap: ${monitor.dailyCapUsd} USD`] : []),
    ...(query ? ["- Query:", "```sql", query, "```"] : []),
  ];
}
