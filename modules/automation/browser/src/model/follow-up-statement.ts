/**
 * The statements the follow-up block writes for one online evaluation, and the read back that tells
 * whether a saved trigger is one it wrote: only a statement that prints back exactly is drawn.
 * Spec: modules/monitor/specs/online-evaluation-editor-follow-up-actions.feature
 */
import {
  BATCH_ALERT_METRICS,
  FOLLOW_UP_DATASET_COLUMNS,
  VALUE_ALERT_DEFAULT_COOLDOWN_MINUTES,
  VALUE_ALERT_DEFAULT_MIN_RESULTS,
  type BatchAlertMetric,
  type NotificationCadence,
  type BatchAlertRule,
  type ValueAlertRule,
} from "@langwatch/automation-contract";

/**
 * When an alert fires: on each failing result, when the pass rate drops under a line, or, at
 * batch level, on a settled window (ADR-263). A batch threshold is a percent for the pass rate.
 */
export type FollowUpWhen =
  | Readonly<{
      kind: "every_fail";
      cadence: NotificationCadence;
      /** The score under which a result counts as a fail; none reads the pass or fail. */
      failLine?: number;
    }>
  | Readonly<{ kind: "rate"; thresholdPercent: number; windowMinutes: number }>
  | Readonly<{
      kind: "score";
      threshold: number;
      windowMinutes: number;
      isStartingLine?: boolean;
    }>
  | Readonly<{
      kind: "batch";
      metric: BatchAlertMetric;
      threshold: number;
      /** The average score line as picked, which follows the judge's range until it is typed. */
      isStartingLine?: boolean;
    }>;

/** The line each batch metric starts at when picked. */
export const BATCH_METRIC_DEFAULTS: Readonly<Record<BatchAlertMetric, number>> = {
  pass_rate: 90,
  average_score: 0.5,
  judged: 100,
  stopped: 1,
};

export const DEFAULT_BATCH_WHEN: FollowUpWhen = {
  kind: "batch",
  metric: "pass_rate",
  threshold: BATCH_METRIC_DEFAULTS.pass_rate,
};

export const DEFAULT_FOLLOW_UP_CADENCE: NotificationCadence = "15min_digest";
export const DEFAULT_RATE_THRESHOLD_PERCENT = 90;
export const DEFAULT_RATE_WINDOW_MINUTES = 60;

/** The lowest and highest score an evaluation answers with. */
export type ScoreRange = Readonly<{ min: number; max: number }>;

/** The average score line an alert starts at: the middle of the range, 0.5 when none is known. */
export function startingScoreLineOf(range: ScoreRange | undefined): number {
  if (!range || !(range.max > range.min)) return BATCH_METRIC_DEFAULTS.average_score;
  const middle = Number(((range.min + range.max) / 2).toPrecision(12));
  const rounded = Math.round(middle * 100) / 100;
  return rounded > range.min && rounded < range.max ? rounded : middle;
}

/** The windows the rate control offers, in minutes. */
export const RATE_WINDOWS_MINUTES = [15, 60, 360, 1440, 10_080] as const;

const FAIL_PATTERN =
  /^SELECT TraceId FROM evaluations WHERE EvaluatorId = '([^']+)' AND (?:Passed = 0|Score < -?[\d.]+(?:e[+-]?\d+)?)$/;
const RATE_PATTERN =
  /^SELECT countIf\(Passed = 1\) \/ count\(\) AS value, count\(\) AS n FROM evaluations WHERE EvaluatorId = '([^']+)' AND Passed IS NOT NULL AND ScheduledAt >= \{dashboard_context_period_start:DateTime64\}$/;
const SCORE_PATTERN =
  /^SELECT avg\(Score\) AS value, count\(\) AS n FROM evaluations WHERE EvaluatorId = '([^']+)' AND Score IS NOT NULL AND ScheduledAt >= \{dashboard_context_period_start:DateTime64\}$/;
const COUNT_PATTERN =
  /^SELECT count\(\) AS value FROM evaluations WHERE EvaluatorId = '([^']+)' AND ScheduledAt >= \{dashboard_context_period_start:DateTime64\}$/;
const PERIOD_START = "ScheduledAt >= {dashboard_context_period_start:DateTime64}";

function quoted(monitorId: string): string {
  return monitorId.replace(/'/g, "''");
}

/** One line, single spaces: how two statements are compared. */
export function normaliseStatement(statement: string): string {
  return statement.replace(/\s+/g, " ").trim();
}

/** What a fail statement names: the evaluation, and for a scored one the line a fail is under. */
type FailOf = Readonly<{ monitorId: string; failLine?: number | undefined }>;

/** Every failing result of the evaluation, one row per result. */
export function printFailStatement({ monitorId, failLine }: FailOf): string {
  const failed = failLine === undefined ? "Passed = 0" : `Score < ${failLine}`;
  return `SELECT TraceId FROM evaluations WHERE EvaluatorId = '${quoted(monitorId)}' AND ${failed}`;
}

/** The rows statement a dataset action writes: the failing results, with what they said. */
export function printDatasetStatement(of: FailOf): string {
  return printFailStatement(of).replace(
    "SELECT TraceId FROM",
    `SELECT ${FOLLOW_UP_DATASET_COLUMNS.join(", ")} FROM`,
  );
}

/** The fail a statement the block wrote reads, or undefined for any other statement. */
export function parseFail({
  query,
  monitorId,
  print,
}: {
  query: string | null | undefined;
  monitorId: string;
  print: (of: FailOf) => string;
}): { failLine?: number } | undefined {
  const statement = normaliseStatement(query ?? "");
  const line = /AND Score < (-?[\d.]+(?:e[+-]?\d+)?)$/.exec(statement)?.[1];
  const fail = line === undefined ? {} : { failLine: Number(line) };
  return statement === print({ monitorId, ...fail }) ? fail : undefined;
}

/** The pass rate over the alert's window among results with an outcome, and their count. */
export function printRateStatement(monitorId: string): string {
  return (
    "SELECT countIf(Passed = 1) / count() AS value, count() AS n FROM evaluations " +
    `WHERE EvaluatorId = '${quoted(monitorId)}' AND Passed IS NOT NULL AND ScheduledAt >= {dashboard_context_period_start:DateTime64}`
  );
}

/** The average score over the alert's window among results with a score, and their count. */
export function printScoreStatement(monitorId: string): string {
  return (
    "SELECT avg(Score) AS value, count() AS n FROM evaluations " +
    `WHERE EvaluatorId = '${quoted(monitorId)}' AND Score IS NOT NULL AND ${PERIOD_START}`
  );
}

/** What a batch alert's statement reads; the settled window decides, the statement names it. */
export function printBatchStatement({
  monitorId,
  metric,
}: {
  monitorId: string;
  metric: BatchAlertMetric;
}): string {
  const evaluator = `EvaluatorId = '${quoted(monitorId)}'`;
  if (metric === "pass_rate") return printRateStatement(monitorId);
  if (metric === "average_score") return printScoreStatement(monitorId);
  return `SELECT count() AS value FROM evaluations WHERE ${evaluator} AND ${PERIOD_START}`;
}

/** The rule a batch alert stores: one window per check, so no window, minimum or cooldown. */
export function buildBatchRule(when: {
  metric: BatchAlertMetric;
  threshold: number;
}): BatchAlertRule {
  const stopped = when.metric === "stopped";
  const threshold =
    when.metric === "pass_rate" ? Math.round(when.threshold * 100) / 10_000 : when.threshold;
  return {
    operator: stopped ? "gte" : "lt",
    threshold: stopped ? 1 : threshold,
    minResults: 0,
    cooldownMinutes: 0,
    batch: { metric: when.metric },
  };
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

/** The value rule the average score control stores: under the line, over the window. */
export function buildScoreRule(when: { threshold: number; windowMinutes: number }): ValueAlertRule {
  return {
    operator: "lt",
    threshold: when.threshold,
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
  if (when.kind === "batch") return printBatchStatement({ monitorId, metric: when.metric });
  if (when.kind === "score") return printScoreStatement(monitorId);
  if (when.kind === "rate") return printRateStatement(monitorId);
  return printFailStatement({ monitorId, failLine: when.failLine });
}

/** The monitor a statement the block wrote names, by its shape; undefined for any other. */
export function parseFollowUpMonitorId(statement: string): string | undefined {
  const normalised = normaliseStatement(statement);
  const match =
    FAIL_PATTERN.exec(normalised) ??
    RATE_PATTERN.exec(normalised) ??
    SCORE_PATTERN.exec(normalised) ??
    COUNT_PATTERN.exec(normalised);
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

/** The line and window of a stored rule the block wrote: under a line, the defaults kept. */
function parseUnderLine(
  params: Readonly<Record<string, unknown>>,
): { threshold: number; windowMinutes: number } | undefined {
  const { operator, threshold, timePeriod, minResults, cooldownMinutes } = params;
  if (operator !== "lt" || typeof threshold !== "number" || typeof timePeriod !== "number") {
    return undefined;
  }
  const defaults =
    (minResults ?? VALUE_ALERT_DEFAULT_MIN_RESULTS) === VALUE_ALERT_DEFAULT_MIN_RESULTS &&
    (cooldownMinutes ?? VALUE_ALERT_DEFAULT_COOLDOWN_MINUTES) ===
      VALUE_ALERT_DEFAULT_COOLDOWN_MINUTES;
  return defaults ? { threshold, windowMinutes: timePeriod } : undefined;
}

/** The rate a stored rule says, when it is the block's. */
function parseRate(params: Readonly<Record<string, unknown>>): FollowUpWhen | undefined {
  const line = parseUnderLine(params);
  if (!line) return undefined;
  const { threshold, windowMinutes: timePeriod } = line;
  const when = {
    kind: "rate" as const,
    thresholdPercent: Math.round(threshold * 10_000) / 100,
    windowMinutes: timePeriod,
  };
  // A threshold finer than the control's hundredths would save rounded: leave it undrawn.
  return buildRateRule(when).threshold === threshold ? when : undefined;
}

/** The batch rule a stored trigger holds, when its statement and rule are the block's. */
function parseBatch({
  statement,
  params,
  monitorId,
}: {
  statement: string;
  params: Readonly<Record<string, unknown>>;
  monitorId: string;
}): FollowUpWhen | undefined {
  const batch = params.batch;
  const metric =
    typeof batch === "object" && batch !== null && "metric" in batch ? batch.metric : undefined;
  const known = BATCH_ALERT_METRICS.find((candidate) => candidate === metric);
  if (!known || typeof params.threshold !== "number") return undefined;
  if (statement !== normaliseStatement(printBatchStatement({ monitorId, metric: known }))) {
    return undefined;
  }
  const threshold =
    known === "pass_rate" ? Math.round(params.threshold * 10_000) / 100 : params.threshold;
  const rule = buildBatchRule({ metric: known, threshold });
  const isBlocks = rule.operator === params.operator && rule.threshold === params.threshold;
  return isBlocks ? { kind: "batch", metric: known, threshold } : undefined;
}

/** Whether the block's controls can show this alert: a windowed one needs an offered window. */
export function isDrawableWhen(when: FollowUpWhen): boolean {
  if (when.kind !== "rate" && when.kind !== "score") return true;
  return (RATE_WINDOWS_MINUTES as readonly number[]).includes(when.windowMinutes);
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
  if (trigger.actionParams.batch !== undefined) {
    return parseBatch({ statement, params: trigger.actionParams, monitorId });
  }
  const fail = parseFail({ query: statement, monitorId, print: printFailStatement });
  if (fail) {
    return { kind: "every_fail", cadence: cadenceOf(trigger.notificationCadence), ...fail };
  }
  if (statement === normaliseStatement(printRateStatement(monitorId))) {
    return parseRate(trigger.actionParams);
  }
  if (statement === normaliseStatement(printScoreStatement(monitorId))) {
    const line = parseUnderLine(trigger.actionParams);
    return line && { kind: "score", ...line };
  }
  return undefined;
}
