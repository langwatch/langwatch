import type { MonitorQueryFields } from "../langwatch-api-monitors.ts";

/** The level in the editor's words: the API still answers a conversation as `thread`. */
export function monitorLevelLabel(level: string): string {
  return level === "thread" ? "conversation" : level;
}

export function variableNames(names: readonly string[]): string {
  return names.map((name) => `{{${name}}}`).join(", ");
}

/** One line for each query field that is set, the query last. */
export function monitorQueryLines(monitor: MonitorQueryFields): string[] {
  const { endRule, schedule, query } = monitor;
  const ends = endRule
    ? [
        endRule.onEndedAttribute ? "on langwatch.conversation.ended" : null,
        endRule.alsoEndsWhen ? `when ${endRule.alsoEndsWhen}` : null,
        endRule.quietMinutes ? `after ${endRule.quietMinutes} quiet minutes` : null,
      ].filter(Boolean)
    : [];
  const window = schedule?.windowDays ? `, over the last ${schedule.windowDays} days` : "";
  return [
    ...(monitor.evaluatorLabel ? [`- Evaluator version: ${monitor.evaluatorLabel}`] : []),
    ...(ends.length > 0 ? [`- Conversation ends: ${ends.join(", or ")}`] : []),
    ...(schedule ? [`- Schedule: ${schedule.cron} (${schedule.timezone})${window}`] : []),
    ...(monitor.dailyCapUsd ? [`- Daily cap: ${monitor.dailyCapUsd} USD`] : []),
    ...(query ? ["- Query:", "```sql", query, "```"] : []),
  ];
}
