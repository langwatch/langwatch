import chalk from "chalk";

import type {
  MonitorEndRule,
  MonitorPrecondition,
  MonitorSchedule,
} from "@/client-sdk/services/monitors";

/** The query fields as a monitor answers them; absent where the project has none. */
export interface MonitorQueryRow {
  level?: string;
  query?: string | null;
  endRule?: MonitorEndRule | null;
  schedule?: MonitorSchedule | null;
  dailyCapUsd?: number | null;
  evaluatorLabel?: string | null;
  preconditions?: MonitorPrecondition[] | null;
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

const RULE_WORDS: Record<MonitorPrecondition["rule"], string> = {
  is: "is",
  contains: "contains",
  not_contains: "does not contain",
  matches_regex: "matches",
};

/** An old row can hold any JSON list, so an entry is checked before it is read. */
const conditionLabel = (condition: MonitorPrecondition | null): string => {
  if (typeof condition?.field !== "string" || typeof condition.rule !== "string") {
    return "a condition that cannot be read";
  }
  const { field, key, subkey, rule, value } = condition;
  const read = [field, key, subkey].filter(Boolean).join(".");
  return `${read} ${RULE_WORDS[rule] ?? rule} "${value}"`;
};

/** The "Only when" conditions in one line, such as `metadata.value.plan is "pro"`. */
export const onlyWhenLabel = (conditions: readonly MonitorPrecondition[]): string =>
  conditions.map(conditionLabel).join(" and ");

/** Label and value of each query field that is set; the query itself last, on its own lines. */
export const queryFieldLines = (monitor: MonitorQueryRow): string[] => {
  const rows: [string, string][] = [];
  if (monitor.evaluatorLabel) rows.push(["Version:", monitor.evaluatorLabel]);
  if (monitor.endRule) rows.push(["Ends:", endLabel(monitor.endRule)]);
  if (monitor.schedule) rows.push(["Schedule:", scheduleLabel(monitor.schedule)]);
  if (monitor.preconditions?.length) {
    rows.push(["Only when:", onlyWhenLabel(monitor.preconditions)]);
  }
  if (monitor.dailyCapUsd) rows.push(["Daily cap:", `${monitor.dailyCapUsd} USD`]);
  return [
    ...rows.map(([label, value]) => `  ${chalk.gray(label.padEnd(10))} ${value}`),
    ...(monitor.query
      ? [`  ${chalk.gray("Query:")}`, ...monitor.query.split("\n").map((line) => `    ${line}`)]
      : []),
  ];
};
