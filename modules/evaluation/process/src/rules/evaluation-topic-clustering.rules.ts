import {
  type ExecuteEvaluationCommandData,
  OTHER_TOPIC_LABEL,
} from "@langwatch/evaluation-contract";
import {
  type EvaluatorEngine,
  type SingleEvaluationResult,
  TOPIC_CLUSTERING_EVALUATOR_TYPE,
} from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";
import type { MonitorMatchPlan } from "@langwatch/monitor-contract";
import { TOPIC_TRACE_INPUT, TOPIC_TRACE_STATEMENT } from "@langwatch/topic-contract";

/**
 * A topic clustering item's result (ADR-262): its window's answer read as the topic's name, or
 * "Other", with the window's cost shared; no judge call, no verdict. Pure.
 * @see modules/evaluation/specs/online-evaluation-topic-clustering.feature
 */
type TopicAnswer = NonNullable<NonNullable<ExecuteEvaluationCommandData["batch"]>["topic"]>;

/** The features whose models a grouping calls, by what each model does. */
export const TOPIC_MODEL_FEATURES = {
  embeddings: "analytics.topic_clustering_embeddings",
  naming: "analytics.topic_clustering_llm",
} as const;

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

/** What LangWatch's topic evaluation reads where a rule refuses its saved query. */
export function topicTraceReadOf(plan: MonitorMatchPlan): {
  query: string;
  plan: MonitorMatchPlan;
} {
  const { name, column } = TOPIC_TRACE_INPUT;
  const variables = [{ name, appFunction: null, text: column, source: null }];
  return { query: TOPIC_TRACE_STATEMENT, plan: { ...plan, variables } };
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
    label: topic.name ?? OTHER_TOPIC_LABEL,
    // An unpriced window stays unpriced, not a known zero.
    ...(topic.costUsd === null ? {} : { cost: { amount: topic.costUsd, currency: "USD" } }),
  };
}

const MODEL_SETTINGS = "for Topic clustering in Settings, Model Providers";
const NEXT_WINDOW = "the next window runs on schedule.";

/** The name a topic window's grouping failure carries, with the cause as `failure`. */
export const TOPIC_WINDOW_FAILED = "TopicWindowFailedError";

/** The cause of a topic window's grouping failure; anything else is not one. */
export function topicWindowFailureOf(
  error: unknown,
): { kind: "topic"; failure: unknown } | { kind: "other" } {
  return error instanceof Error && error.name === TOPIC_WINDOW_FAILED && "failure" in error
    ? { kind: "topic", failure: error.failure }
    : { kind: "other" };
}

/** Why a topic clustering window failed, as its window record shows it. */
export const TOPIC_WINDOW_FAILURE = {
  noEmbeddingsModel: `Topic clustering has no embeddings model. Choose one ${MODEL_SETTINGS}; ${NEXT_WINDOW}`,
  noNamingModel: `Topic clustering has no model to name topics. Choose one ${MODEL_SETTINGS}; ${NEXT_WINDOW}`,
  embeddingsRefused: `The embeddings provider refused the call. Check that its key may use embedding models, or choose another embeddings model ${MODEL_SETTINGS}.`,
  namingRefused: `The topic naming model could not name the topics. Check that its key may use this model, or choose another model ${MODEL_SETTINGS}.`,
  embeddingsBusy: `The embeddings provider was busy or unavailable; ${NEXT_WINDOW}`,
  namingBusy: `The topic naming model was busy or unavailable; ${NEXT_WINDOW}`,
  contentFiltered: `The provider's content filter refused the texts to group; ${NEXT_WINDOW}`,
  unexplained: `Topic clustering failed over this window; ${NEXT_WINDOW}`,
} as const;

/**
 * A failed topic window's reason, named by the model that failed: the embeddings model or the
 * naming model, missing, refusing, or busy or unavailable. Another customer refusal keeps its
 * own words.
 */
export function topicWindowFailureReasonOf(error: unknown): string {
  if (!HandledError.isHandled(error)) return TOPIC_WINDOW_FAILURE.unexplained;
  const embeddings = error.meta.role === "EMBEDDINGS";
  switch (error.code) {
    case "model_not_configured":
      return embeddings
        ? TOPIC_WINDOW_FAILURE.noEmbeddingsModel
        : TOPIC_WINDOW_FAILURE.noNamingModel;
    case "ai_content_filtered":
      return TOPIC_WINDOW_FAILURE.contentFiltered;
    case "ai_call_failed":
      if (error.retryable) {
        return embeddings ? TOPIC_WINDOW_FAILURE.embeddingsBusy : TOPIC_WINDOW_FAILURE.namingBusy;
      }
      return embeddings
        ? TOPIC_WINDOW_FAILURE.embeddingsRefused
        : TOPIC_WINDOW_FAILURE.namingRefused;
    default:
      return error.fault === "customer" ? error.message : TOPIC_WINDOW_FAILURE.unexplained;
  }
}
