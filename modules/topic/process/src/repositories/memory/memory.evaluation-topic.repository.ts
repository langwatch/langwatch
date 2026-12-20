import type {
  EvaluationTopicRepository,
  EvaluationTopicRow,
  NewEvaluationTopic,
} from "../evaluation-topic.repository.ts";

let nextId = 0;
const withId = (topic: NewEvaluationTopic): EvaluationTopicRow => ({
  ...topic,
  id: `evaltopic_${++nextId}`,
});

/** The memory twin: each evaluation's topics in insertion order. */
export class MemoryEvaluationTopicRepository implements EvaluationTopicRepository {
  readonly #topics = new Map<string, EvaluationTopicRow[]>();

  static create(): MemoryEvaluationTopicRepository {
    return new MemoryEvaluationTopicRepository();
  }

  private constructor() {}

  async findForEvaluation(input: {
    projectId: string;
    monitorId: string;
  }): Promise<EvaluationTopicRow[]> {
    return [...(this.#topics.get(keyOf(input)) ?? [])];
  }

  async replaceForEvaluation(input: {
    projectId: string;
    monitorId: string;
    topics: readonly NewEvaluationTopic[];
  }): Promise<void> {
    this.#topics.set(keyOf(input), input.topics.map(withId));
  }

  async seedIfEmpty(input: {
    projectId: string;
    monitorId: string;
    topics: readonly NewEvaluationTopic[];
  }): Promise<number> {
    if ((this.#topics.get(keyOf(input)) ?? []).length > 0) return 0;
    this.#topics.set(keyOf(input), input.topics.map(withId));
    return input.topics.length;
  }

  async addForEvaluation(input: {
    projectId: string;
    monitorId: string;
    topics: readonly NewEvaluationTopic[];
  }): Promise<void> {
    this.#topics.set(keyOf(input), [
      ...(this.#topics.get(keyOf(input)) ?? []),
      ...input.topics.map(withId),
    ]);
  }
}

function keyOf(input: { projectId: string; monitorId: string }): string {
  return `${input.projectId}\u0000${input.monitorId}`;
}
