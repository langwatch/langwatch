/**
 * The Results tab's topics of a topic clustering evaluation: which evaluations are one, and where
 * a topic's row opens the traces it labelled (ADR-262). Pure.
 * @see modules/monitor/specs/online-evaluation-editor-topic-clustering.feature
 */
import { TOPIC_CLUSTERING_EVALUATOR_TYPE } from "@langwatch/evaluator-contract";
import { monitorBatchPeriodOf, monitorScheduleSchema } from "@langwatch/monitor-contract";
import { escapeValue } from "@langwatch/trace-contract";

/** Whether the saved evaluator groups topics, so its Results tab lists them. */
export function isTopicClusteringEvaluator(
  evaluator: Readonly<{ type: string; config: unknown }> | null | undefined,
): boolean {
  if (evaluator?.type !== "evaluator") return false;
  const config = evaluator.config;
  return (
    config !== null &&
    typeof config === "object" &&
    (config as Record<string, unknown>).evaluatorType === TOPIC_CLUSTERING_EVALUATOR_TYPE
  );
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const PERIOD_MS = { hourly: HOUR_MS, daily: DAY_MS, weekly: 7 * DAY_MS } as const;
/** The longest window a schedule may name, for a custom cron whose period is not known here. */
const LONGEST_WINDOW_MS = 90 * DAY_MS;

/** How far back from its run a batch reads traces: its window days, else one period. */
export function batchSourceSpanMsOf(schedule: unknown): number {
  const parsed = monitorScheduleSchema.safeParse(schedule);
  if (!parsed.success) return LONGEST_WINDOW_MS;
  if (parsed.data.windowDays) return parsed.data.windowDays * DAY_MS;
  const period = monitorBatchPeriodOf(parsed.data.cron);
  return period === "custom" ? LONGEST_WINDOW_MS : PERIOD_MS[period];
}

/**
 * The trace explorer filtered to this evaluation's results with the topic. The evaluator filter
 * keeps the results run in the window; the trace time reaches back over the traces they read.
 */
export function topicTracesHrefOf({
  projectSlug,
  monitorId,
  topic,
  start,
  end,
  sourceSpanMs,
}: {
  projectSlug: string;
  monitorId: string;
  topic: string;
  start: number;
  end: number;
  sourceSpanMs: number;
}): string {
  const params = new URLSearchParams({
    q: `(evaluator:${escapeValue(monitorId)} AND evaluatorLabel:${escapeValue(topic)})`,
    from: String(start - sourceSpanMs),
    to: String(end),
  });
  return `/${projectSlug}/traces#all-traces?${params.toString()}`;
}
