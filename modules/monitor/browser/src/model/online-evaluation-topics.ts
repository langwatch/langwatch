/**
 * The Results tab's topics of a topic clustering evaluation: which evaluations are one, and where
 * a topic's row opens the traces it labelled (ADR-262). Pure.
 * @see modules/monitor/specs/online-evaluation-editor-topic-clustering.feature
 */
import { OTHER_TOPIC_LABEL, type OnlineEvaluationTopics } from "@langwatch/evaluation-contract";
import { TOPIC_CLUSTERING_EVALUATOR_TYPE } from "@langwatch/evaluator-contract";
import { monitorBatchPeriodOf, monitorScheduleSchema } from "@langwatch/monitor-contract";
import { escapeValue } from "@langwatch/trace-contract";

import { resultTracesHrefOf } from "./online-evaluation-drilldown.ts";
import { formatPercent, judgedCountOf } from "./online-evaluation-results-words.ts";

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

/**
 * How far back from its run a batch reads traces: its window days, else one period plus the hour
 * a clock change can add to a period read off the cron. The link filters by evaluator and label,
 * so the extra hour shows no stray trace.
 */
export function batchSourceSpanMsOf(schedule: unknown): number {
  const parsed = monitorScheduleSchema.safeParse(schedule);
  if (!parsed.success) return LONGEST_WINDOW_MS;
  if (parsed.data.windowDays) return parsed.data.windowDays * DAY_MS;
  const period = monitorBatchPeriodOf(parsed.data.cron);
  return period === "custom" ? LONGEST_WINDOW_MS : PERIOD_MS[period] + HOUR_MS;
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
  return resultTracesHrefOf({
    projectSlug,
    monitorId,
    start,
    end,
    condition: `evaluatorLabel:${escapeValue(topic)}`,
    leadMs: sourceSpanMs,
  });
}

/** The items counted, named conversations, traces, or both when a window holds both kinds. */
export function topicItemsWordsOf(
  topics: Pick<OnlineEvaluationTopics, "totalItems" | "conversationItems">,
): string {
  const { totalItems, conversationItems } = topics;
  if (conversationItems === totalItems) {
    return judgedCountOf({ value: totalItems, level: "conversation" });
  }
  if (conversationItems === 0) return judgedCountOf({ value: totalItems, level: "trace" });
  return `${totalItems.toLocaleString("en-US")} conversations and traces`;
}

/** The Results tab's headline and Judged tiles of a topic clustering evaluation. */
export type TopicTiles = Readonly<{
  headline: { label: string; value: string; hint: string } | null;
  judged: number;
}>;

/**
 * Those tiles over the Topics card's items, each conversation once at its latest topic, so
 * windows that overlap never count a conversation twice (ADR-262).
 */
export function topicTilesOf(topics: OnlineEvaluationTopics): TopicTiles {
  const named = topics.topics.filter((topic) => topic.name !== OTHER_TOPIC_LABEL);
  const leading = named[0] ?? topics.topics[0];
  return {
    headline: leading
      ? {
          label: "Topics",
          value: named.length.toLocaleString("en-US"),
          hint: `largest ${leading.name}, ${formatPercent(leading.share)} of ${topicItemsWordsOf(topics)}`,
        }
      : null,
    judged: topics.totalItems,
  };
}
