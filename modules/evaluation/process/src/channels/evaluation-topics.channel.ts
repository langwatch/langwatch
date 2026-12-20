import type { TopicApi } from "@langwatch/topic-contract";

/**
 * What evaluation asks topic for a topic clustering window (ADR-262). Bound to topic's API, not a
 * peer, since topic already depends on evaluation (§5).
 */
export type EvaluationTopics = Pick<TopicApi, "clusterWindow">;
