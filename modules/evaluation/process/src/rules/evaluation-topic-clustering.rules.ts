import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import {
  type EvaluatorEngine,
  type SingleEvaluationResult,
  TOPIC_CLUSTERING_EVALUATOR_TYPE,
} from "@langwatch/evaluator-contract";
import { TOPIC_OTHER_LABEL } from "@langwatch/topic-contract";

/**
 * A topic clustering item's result (ADR-262): its window's answer read as the topic's name, or
 * "Other", with the window's cost shared; no judge call, no verdict. Pure.
 * @see modules/evaluation/specs/online-evaluation-topic-clustering.feature
 */
type TopicAnswer = NonNullable<NonNullable<ExecuteEvaluationCommandData["batch"]>["topic"]>;

/** Why a topic clustering item has no topic. */
export const TOPIC_SKIP = {
  needsBatch: "Topic clustering runs only at batch level",
  noText: (noun: string) => `The ${noun} has no text to group`,
  tooFew: ({ count, minimum, noun }: { count: number; minimum: number; noun: string }) =>
    `At least ${minimum} ${noun}s with text are needed to find topics; this window had ${count}`,
} as const;

export function isTopicClusteringEngine(engine: EvaluatorEngine | null | undefined): boolean {
  return engine?.kind === "specialised" && engine.evaluatorType === TOPIC_CLUSTERING_EVALUATOR_TYPE;
}

/** The item's result from its window's answer; a conversation item reads "conversation". */
export function topicResultOf({
  topic,
  isConversation,
}: {
  topic: TopicAnswer | undefined;
  isConversation: boolean;
}): SingleEvaluationResult {
  const noun = isConversation ? "conversation" : "trace";
  if (!topic) return { status: "skipped", details: TOPIC_SKIP.needsBatch };
  if (topic.kind === "no_text") return { status: "skipped", details: TOPIC_SKIP.noText(noun) };
  if (topic.kind === "too_few_texts") {
    return { status: "skipped", details: TOPIC_SKIP.tooFew({ ...topic, noun }) };
  }
  return {
    status: "processed",
    label: topic.name ?? TOPIC_OTHER_LABEL,
    // An unpriced window stays unpriced, not a known zero.
    ...(topic.costUsd === null ? {} : { cost: { amount: topic.costUsd, currency: "USD" } }),
  };
}
