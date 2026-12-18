/**
 * The statements the follow-up block writes for one online evaluation, and the read back that tells
 * whether a saved trigger is one it wrote: only a statement that prints back exactly is drawn.
 * Spec: modules/monitor/specs/online-evaluation-editor-follow-up-actions.feature
 */
import {
  VALUE_ALERT_DEFAULT_COOLDOWN_MINUTES,
  VALUE_ALERT_DEFAULT_MIN_RESULTS,
  type NotificationCadence,
  type ValueAlertRule,
} from "@langwatch/automation-contract";

/** When an alert fires: on each failing result, or when the pass rate drops under a line. */
export type FollowUpWhen =
  | Readonly<{ kind: "every_fail"; cadence: NotificationCadence }>
  | Readonly<{ kind: "rate"; thresholdPercent: number; windowMinutes: number }>;

export const DEFAULT_FOLLOW_UP_CADENCE: NotificationCadence = "15min_digest";
export const DEFAULT_RATE_THRESHOLD_PERCENT = 90;
export const DEFAULT_RATE_WINDOW_MINUTES = 60;

/** The windows the rate control offers, in minutes. */
export const RATE_WINDOWS_MINUTES = [15, 60, 360, 1440] as const;

const FAIL_PATTERN =
  /^SELECT TraceId FROM evaluations WHERE EvaluatorId = '([^']+)' AND Passed = 0$/;
const RATE_PATTERN =
  /^SELECT countIf\(Passed = 1\) \/ count\(\) AS value, count\(\) AS n FROM evaluations WHERE EvaluatorId = '([^']+)' AND Passed IS NOT NULL AND ScheduledAt >= \{dashboard_context_period_start:DateTime64\}$/;

function quoted(monitorId: string): string {
  return monitorId.replace(/'/g, "''");
}

/** One line, single spaces: how two statements are compared. */
export function normaliseStatement(statement: string): string {
  return statement.replace(/\s+/g, " ").trim();
}

/** Every failing result of the evaluation, one row per result. */
export function printFailStatement(monitorId: string): string {
  return `SELECT TraceId FROM evaluations WHERE EvaluatorId = '${quoted(monitorId)}' AND Passed = 0`;
}

/** The rows statement a dataset action writes: the failing results, with what they said. */
export function printDatasetStatement(monitorId: string): string {
  return printFailStatement(monitorId).replace(
    "SELECT TraceId FROM",
    "SELECT TraceId, Passed, Score, Label, Reason FROM",
  );
}

/** The pass rate over the alert's window among results with an outcome, and their count. */
export function printRateStatement(monitorId: string): string {
  return (
    "SELECT countIf(Passed = 1) / count() AS value, count() AS n FROM evaluations " +
    `WHERE EvaluatorId = '${quoted(monitorId)}' AND Passed IS NOT NULL AND ScheduledAt >= {dashboard_context_period_start:DateTime64}`
  );
}

/** The value rule the rate control stores: under the line, over the window, defaults kept. */
export function buildRateRule(when: {
  thresholdPercent: number;
  windowMinutes: number;
}): ValueAlertRule {
  return {
    operator: "lt",
    threshold: Math.round(when.thresholdPercent * 100) / 10_000,
    timePeriod: when.windowMinutes,
    minResults: VALUE_ALERT_DEFAULT_MIN_RESULTS,
    cooldownMinutes: VALUE_ALERT_DEFAULT_COOLDOWN_MINUTES,
  };
}

/** The statement a control writes for this evaluation. */
export function printFollowUpStatement({
  monitorId,
  when,
}: {
  monitorId: string;
  when: FollowUpWhen;
}): string {
  return when.kind === "rate" ? printRateStatement(monitorId) : printFailStatement(monitorId);
}

/** The monitor a statement the block wrote names, by its shape; undefined for any other. */
export function parseFollowUpMonitorId(statement: string): string | undefined {
  const normalised = normaliseStatement(statement);
  const match = FAIL_PATTERN.exec(normalised) ?? RATE_PATTERN.exec(normalised);
  return match?.[1]?.replace(/''/g, "'");
}

type StoredTrigger = Readonly<{
  query?: string | null | undefined;
  actionParams: Readonly<Record<string, unknown>>;
  notificationCadence: string;
}>;

function cadenceOf(value: string): NotificationCadence {
  const known: readonly string[] = ["immediate", "5min_digest", "15min_digest", "hourly_digest"];
  return known.includes(value) ? (value as NotificationCadence) : DEFAULT_FOLLOW_UP_CADENCE;
}

/** The rate a stored rule says, when it is the block's: under a line, the defaults kept. */
function parseRate(params: Readonly<Record<string, unknown>>): FollowUpWhen | undefined {
  const { operator, threshold, timePeriod, minResults, cooldownMinutes } = params;
  if (operator !== "lt" || typeof threshold !== "number" || typeof timePeriod !== "number") {
    return undefined;
  }
  const defaults =
    (minResults ?? VALUE_ALERT_DEFAULT_MIN_RESULTS) === VALUE_ALERT_DEFAULT_MIN_RESULTS &&
    (cooldownMinutes ?? VALUE_ALERT_DEFAULT_COOLDOWN_MINUTES) ===
      VALUE_ALERT_DEFAULT_COOLDOWN_MINUTES;
  if (!defaults) return undefined;
  const when = {
    kind: "rate" as const,
    thresholdPercent: Math.round(threshold * 10_000) / 100,
    windowMinutes: timePeriod,
  };
  // A threshold finer than the control's hundredths would save rounded: leave it undrawn.
  return buildRateRule(when).threshold === threshold ? when : undefined;
}

/** The controls that print this trigger back exactly, or undefined when the block cannot. */
export function parseFollowUpWhen({
  trigger,
  monitorId,
}: {
  trigger: StoredTrigger;
  monitorId: string;
}): FollowUpWhen | undefined {
  const statement = normaliseStatement(trigger.query ?? "");
  if (statement === normaliseStatement(printFailStatement(monitorId))) {
    return { kind: "every_fail", cadence: cadenceOf(trigger.notificationCadence) };
  }
  if (statement === normaliseStatement(printRateStatement(monitorId))) {
    return parseRate(trigger.actionParams);
  }
  return undefined;
}
