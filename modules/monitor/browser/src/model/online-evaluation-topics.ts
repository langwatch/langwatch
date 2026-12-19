/**
 * The Results tab's topics of a topic clustering evaluation: which evaluations are one, and where
 * a topic's row opens the traces it labelled (ADR-262). Pure.
 * @see modules/monitor/specs/online-evaluation-editor-topic-clustering.feature
 */
import { TOPIC_CLUSTERING_EVALUATOR_TYPE } from "@langwatch/evaluator-contract";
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

/** The trace explorer over the window, filtered to this evaluation's results with the topic. */
export function topicTracesHrefOf({
  projectSlug,
  monitorId,
  topic,
  start,
  end,
}: {
  projectSlug: string;
  monitorId: string;
  topic: string;
  start: number;
  end: number;
}): string {
  const params = new URLSearchParams({
    q: `(evaluator:${escapeValue(monitorId)} AND evaluatorLabel:${escapeValue(topic)})`,
    from: String(start),
    to: String(end),
  });
  return `/${projectSlug}/traces#all-traces?${params.toString()}`;
}
