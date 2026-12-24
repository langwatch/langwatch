import type { ListMetric } from "./experiment-list-metrics.ts";

/**
 * A cost the way a scan reads it: "$9.28", "$0.019", "$128"; a dash without one. A real cost
 * under a tenth of a cent is "<$0.001", so a paid run never reads as free.
 */
export function formatUsd(value: number | undefined | null): string {
  if (value === undefined || value === null) return "–";
  if (value >= 100) return `$${value.toFixed(0)}`;
  if (value >= 0.1) return `$${value.toFixed(2)}`;
  if (value > 0 && value < 0.001) return "<$0.001";
  return `$${value.toFixed(3)}`;
}

export const metricNoun = (metric: ListMetric) =>
  metric.kind === "passRate" ? "pass rate" : "average score";

/** A column header that says what its numbers are: "Pass rate (correct)", "Avg score (overlap)". */
export const metricHeader = (metric: ListMetric) =>
  `${metric.kind === "passRate" ? "Pass rate" : "Avg score"} (${metric.label})`;

/** An average score at a readable precision, whatever the evaluator's scale. */
export function formatScore(value: number): string {
  const magnitude = Math.abs(value);
  if (magnitude >= 1000) return Math.round(value).toLocaleString("en-US");
  if (magnitude >= 100) return value.toFixed(1);
  if (magnitude >= 1) return value.toFixed(2);
  return value.toFixed(3);
}

export const formatMetricValue = ({ metric, value }: { metric: ListMetric; value: number }) =>
  metric.kind === "passRate" ? `${value.toFixed(1)}%` : formatScore(value);

export type ChangeInWords = {
  /** The chip: "1.3 pt better", "up 0.120", "no change". */
  text: string;
  tone: "good" | "bad" | "flat";
  /** The number of the run it is compared with: "vs run #2" follows the chip. */
  against: number;
};

/**
 * A change between two values of one metric against an earlier run, in words: "1.3 pt better",
 * "up 0.120", "no change". A score has no stored better direction, so it is only up or down.
 */
export function describeChange({
  delta,
  kind,
  against,
}: {
  delta: number;
  kind: ListMetric["kind"];
  /** The number of the run it is compared with. */
  against: number;
}): ChangeInWords {
  const size = Math.abs(delta);
  if (kind === "score") {
    const flat = Number(formatScore(size).replace(/,/g, "")) === 0;
    return {
      text: flat ? "no change" : `${delta > 0 ? "up" : "down"} ${formatScore(size)}`,
      tone: "flat",
      against,
    };
  }
  if (size < 0.5) return { text: "no change", tone: "flat", against };
  const better = delta > 0;
  return {
    text: `${size.toFixed(1)} pt ${better ? "better" : "worse"}`,
    tone: better ? "good" : "bad",
    against,
  };
}
