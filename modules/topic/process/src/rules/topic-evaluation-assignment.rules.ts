/**
 * Which results of a project's default topic evaluation land on its traces' TopicId, and under
 * which topic id. ADR-266, decision 10.
 * @see modules/topic/specs/topic-move-to-evaluation.feature
 */
import { createHash } from "node:crypto";

import { isUnreactedEvaluationOrigin, OTHER_TOPIC_LABEL } from "@langwatch/evaluation-contract";
import { TOPIC_CLUSTERING_EVALUATOR_TYPE } from "@langwatch/evaluator-contract";
import { derive } from "@langwatch/ksuid";

import type { TopicDefaultEvaluationRow } from "../repositories/topic-default-evaluation.repository.ts";
import { isSameTopicName } from "./topic-hierarchy.rules.ts";

/** The second every evaluation topic id carries, so every worker derives the same id. */
const EVALUATION_TOPIC_ID_SECONDS = 1_797_638_400;

/** A reported result as the switch reads it. */
export type ReportedTopicResult = Readonly<{
  evaluatorId: string;
  evaluatorType: string;
  traceId?: string | undefined;
  status: string;
  label?: string | null | undefined;
  origin?: string | null | undefined;
}>;

/** What a result names for its trace: a topic, or nothing for the readers to land. */
export type TopicResultLabel =
  | Readonly<{ kind: "topic"; traceId: string; name: string }>
  | Readonly<{ kind: "none" }>;

/**
 * The topic a live result of the default topic evaluation names for its trace; none for any other
 * evaluator type, a backfill or audit result (its trace keeps the topic it has), an error or skip,
 * or "Other".
 */
export function topicResultLabelOf(result: ReportedTopicResult): TopicResultLabel {
  const none = { kind: "none" } as const;
  if (result.evaluatorType !== TOPIC_CLUSTERING_EVALUATOR_TYPE) return none;
  if (result.status !== "processed" || isUnreactedEvaluationOrigin(result.origin)) return none;
  const name = result.label?.trim();
  if (!result.traceId || !name || isSameTopicName(name, OTHER_TOPIC_LABEL)) return none;
  return { kind: "topic", traceId: result.traceId, name };
}

/** Whether the readers read this project's topics from the evaluation: its move created it. */
export function readsEvaluationTopics(
  row: Pick<TopicDefaultEvaluationRow, "monitorId" | "monitorCreated"> | null,
): row is Pick<TopicDefaultEvaluationRow, "monitorCreated"> & { monitorId: string } {
  return row !== null && row.monitorCreated && row.monitorId !== null;
}

/**
 * The topic id a name lands under: the daily clustering's top-level topic of the same name when
 * there is one, so a carried-over topic keeps its id, else an id derived from the evaluation and
 * the name, the same on every worker.
 */
export function evaluationTopicIdOf({
  name,
  monitorId,
  projectId,
  environment,
  topLevelTopics,
}: {
  name: string;
  monitorId: string;
  projectId: string;
  environment: string;
  topLevelTopics: readonly Readonly<{ id: string; name: string }>[];
}): { id: string; carriedOver: boolean } {
  const kept = topLevelTopics.find((topic) => isSameTopicName(topic.name, name));
  if (kept) return { id: kept.id, carriedOver: true };
  const normal = name.trim().replace(/\s+/g, " ").toLowerCase();
  const seed = createHash("sha256")
    .update(`evaluation-topic:${projectId}:${monitorId}:${normal}`)
    .digest();
  const id = derive({
    environment,
    resource: "topic",
    timestamp: EVALUATION_TOPIC_ID_SECONDS,
    seed,
  }).toString();
  return { id, carriedOver: false };
}
