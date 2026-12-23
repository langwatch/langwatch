import chalk from "chalk";

import type { MonitorEndRule, MonitorSchedule } from "@/client-sdk/services/monitors";

/** The query fields as a monitor answers them; absent where the project has none. */
export interface MonitorQueryRow {
  level?: string;
  query?: string | null;
  endRule?: MonitorEndRule | null;
  schedule?: MonitorSchedule | null;
  dailyCapUsd?: number | null;
  evaluatorLabel?: string | null;
}

/** The level in the editor's words: the API still answers a conversation as `thread`. */
export const levelLabel = (level: string): string => (level === "thread" ? "conversation" : level);

const endLabel = (rule: MonitorEndRule): string =>
  [
    rule.onEndedAttribute ? "on langwatch.conversation.ended" : null,
    rule.alsoEndsWhen ? `when ${rule.alsoEndsWhen}` : null,
    rule.quietMinutes
      ? `after ${rule.quietMinutes} minute${rule.quietMinutes === 1 ? "" : "s"} with no new trace`
      : null,
  ]
    .filter(Boolean)
    .join(", or ");

const scheduleLabel = (schedule: MonitorSchedule): string => {
  const window = schedule.windowDays ? `, over the last ${schedule.windowDays} days` : "";
  return `${schedule.cron} (${schedule.timezone})${window}`;
};

/** Label and value of each query field that is set; the query itself last, on its own lines. */
export const queryFieldLines = (monitor: MonitorQueryRow): string[] => {
  const rows: [string, string][] = [];
  if (monitor.evaluatorLabel) rows.push(["Version:", monitor.evaluatorLabel]);
  if (monitor.endRule) rows.push(["Ends:", endLabel(monitor.endRule)]);
  if (monitor.schedule) rows.push(["Schedule:", scheduleLabel(monitor.schedule)]);
  if (monitor.dailyCapUsd) rows.push(["Daily cap:", `${monitor.dailyCapUsd} USD`]);
  return [
    ...rows.map(([label, value]) => `  ${chalk.gray(label.padEnd(10))} ${value}`),
    ...(monitor.query
      ? [`  ${chalk.gray("Query:")}`, ...monitor.query.split("\n").map((line) => `    ${line}`)]
      : []),
  ];
};
