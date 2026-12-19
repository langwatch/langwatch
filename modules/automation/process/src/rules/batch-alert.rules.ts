/**
 * The pure half of an alert on the batch results of an online evaluation: which value a settled
 * window gives each metric, and the incident group one window opens. ADR-263;
 * spec: specs/trigger-batch-alerts.feature.
 */
import {
  evaluateCustomGraphThreshold,
  isBatchAlertRule,
  parseValueAlertRule,
  type BatchAlertMetric,
  type ValueAlertRule,
} from "@langwatch/automation-contract";
import type { EvaluationBatchWindowSettledEventData } from "@langwatch/evaluation-contract";
import { Temporal } from "@langwatch/time";

/** The window statuses that read as a batch that stopped early. */
const STOPPED_STATUSES: ReadonlySet<string> = new Set(["capped", "limited", "failed"]);

type SettledCounts = Pick<
  EvaluationBatchWindowSettledEventData,
  "status" | "judged" | "passed" | "withVerdict" | "averageScore"
>;

/** What a metric reads from a settled window: its value, or none (no verdict, no score). */
export type BatchAlertReading =
  | Readonly<{ kind: "value"; value: number }>
  | Readonly<{ kind: "no_value" }>;

const NO_VALUE: BatchAlertReading = { kind: "no_value" };

function valueOf(value: number | null): BatchAlertReading {
  return value === null ? NO_VALUE : { kind: "value", value };
}

export function readBatchAlertValue({
  metric,
  window,
}: {
  metric: BatchAlertMetric;
  window: SettledCounts;
}): BatchAlertReading {
  switch (metric) {
    case "pass_rate":
      return window.withVerdict === 0 ? NO_VALUE : valueOf(window.passed / window.withVerdict);
    case "average_score":
      return valueOf(window.averageScore);
    case "judged":
      return valueOf(window.judged);
    case "stopped":
      return valueOf(STOPPED_STATUSES.has(window.status) ? 1 : 0);
  }
}

/** What a batch alert decides for one settled window. */
export type BatchAlertDecision = "no_value" | "not_breached" | "fire";

export function decideBatchAlert({
  rule,
  window,
}: {
  rule: Pick<ValueAlertRule, "operator" | "threshold"> & { batch: { metric: BatchAlertMetric } };
  window: SettledCounts;
}): { decision: BatchAlertDecision; value: number | null } {
  const reading = readBatchAlertValue({ metric: rule.batch.metric, window });
  if (reading.kind === "no_value") return { decision: "no_value", value: null };
  const { value } = reading;
  const { breached } = evaluateCustomGraphThreshold({
    value,
    threshold: rule.threshold,
    operator: rule.operator,
  });
  return { decision: breached ? "fire" : "not_breached", value };
}

/** Whether a trigger's stored params hold a batch alert's rule. */
export function isBatchAlertParams(actionParams: Record<string, unknown> | undefined): boolean {
  const rule = actionParams === undefined ? undefined : parseValueAlertRule(actionParams);
  return rule !== undefined && isBatchAlertRule(rule);
}

/** One incident group per window, so a window fires once and the next one fires on its own. */
export function batchAlertGroupKey({ periodEndMs }: { periodEndMs: number }): string {
  return `window:${periodEndMs}`;
}

/** Whether an incident's group is a window that ended before this one; a later one stays open. */
export function isEarlierBatchWindow({
  groupKey,
  periodEndMs,
}: {
  groupKey: string;
  periodEndMs: number;
}): boolean {
  const ended = groupKey.startsWith("window:") ? Number(groupKey.slice("window:".length)) : NaN;
  return Number.isFinite(ended) && ended < periodEndMs;
}

const METRIC_LABELS: Record<BatchAlertMetric, string> = {
  pass_rate: "batch pass rate (%)",
  average_score: "batch average score",
  judged: "judged in the batch",
  stopped: "batch stopped early (1 is yes)",
};

export function batchAlertMetricLabel({ metric }: { metric: BatchAlertMetric }): string {
  return METRIC_LABELS[metric];
}

/** A batch alert's value and line as its message shows them: a pass rate in percent. */
export function batchAlertShownValues({
  metric,
  value,
  threshold,
}: {
  metric: BatchAlertMetric;
  value: number;
  threshold: number;
}): { value: number; threshold: number } {
  if (metric !== "pass_rate") return { value, threshold };
  const percent = (fraction: number) => Math.round(fraction * 1000) / 10;
  return { value: percent(value), threshold: percent(threshold) };
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function utcMoment(ms: number): { day: string; time: string } {
  const at = Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO("UTC");
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    day: `${at.day} ${MONTHS[at.month - 1]}`,
    time: `${pad(at.hour)}:${pad(at.minute)}`,
  };
}

/** The window an alert speaks of, e.g. "batch of 19 Dec, 02:00 to 03:00 UTC". */
export function batchAlertPeriodLabel({
  periodStartMs,
  periodEndMs,
}: {
  periodStartMs: number;
  periodEndMs: number;
}): string {
  const start = utcMoment(periodStartMs);
  const end = utcMoment(periodEndMs);
  return start.day === end.day
    ? `batch of ${start.day}, ${start.time} to ${end.time} UTC`
    : `batch from ${start.day}, ${start.time} to ${end.day}, ${end.time} UTC`;
}
