/** One topic an online evaluation's topic clustering keeps between windows (ADR-262). */
export type EvaluationTopicRow = Readonly<{
  id: string;
  name: string;
  centroid: number[];
  p95Distance: number;
  embeddingsModel: string;
}>;

/** A topic to keep; the repository gives it its id. */
export type NewEvaluationTopic = Omit<EvaluationTopicRow, "id">;

type EvaluationScope = Readonly<{ projectId: string; monitorId: string }>;

/** The `EvaluationTopic` rows, one set per online evaluation. */
export interface EvaluationTopicRepository {
  /** The evaluation's topics, oldest first. */
  findForEvaluation(input: EvaluationScope): Promise<EvaluationTopicRow[]>;
  /** Drops the evaluation's topics and keeps `topics` in their place. */
  replaceForEvaluation(
    input: EvaluationScope & { topics: readonly NewEvaluationTopic[] },
  ): Promise<void>;
  /** Keeps `topics` only when the evaluation keeps none yet, in one write; how many it kept. */
  seedIfEmpty(input: EvaluationScope & { topics: readonly NewEvaluationTopic[] }): Promise<number>;
  /** Keeps `topics` beside the evaluation's existing ones. */
  addForEvaluation(
    input: EvaluationScope & { topics: readonly NewEvaluationTopic[] },
  ): Promise<void>;
}
