/**
 * The Results tab's topics of a topic clustering evaluation: which evaluations are one, and where
 * a topic's row opens the traces it labelled (ADR-262). Pure.
 * @see modules/monitor/specs/online-evaluation-editor-topic-clustering.feature
 */
import { OTHER_TOPIC_LABEL, type OnlineEvaluationTopics } from "@langwatch/evaluation-contract";
import { TOPIC_CLUSTERING_EVALUATOR_TYPE } from "@langwatch/evaluator-contract";
import { monitorScheduleSchema } from "@langwatch/monitor-contract";
import { batchPeriodOf } from "@langwatch/monitor-contract/draft";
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

/** The closed windows a batch catches up on after a gap (ADR-261), each run late. */
const CATCH_UP_WINDOWS = 7;

/**
 * How far back from a result a batch may have read traces: its window (window days, else one
 * period plus a clock-change hour) and the periods a late catch-up run follows it by. The link
 * reaches back only in trace time; the evaluator's runs stay bounded to the window.
 */
export function batchSourceSpanMsOf(schedule: unknown): number {
  const parsed = monitorScheduleSchema.safeParse(schedule);
  if (!parsed.success) return LONGEST_WINDOW_MS;
  const period = batchPeriodOf(parsed.data.cron);
  const windowDaysMs = (parsed.data.windowDays ?? 0) * DAY_MS;
  if (period === "custom") return Math.max(LONGEST_WINDOW_MS, windowDaysMs);
  const window = windowDaysMs || PERIOD_MS[period];
  return window + HOUR_MS + CATCH_UP_WINDOWS * PERIOD_MS[period];
}

/**
 * The trace explorer filtered to this evaluation's results with the topic, run in the window;
 * the trace time reaches back over the traces they read.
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
