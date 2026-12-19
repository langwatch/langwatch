import type {
  TopicWindowClusteringInput,
  TopicWindowClusteringResult,
} from "@langwatch/topic-contract";

import type { EvaluationTopics } from "../evaluation-topics.channel.ts";

type Answer = (input: TopicWindowClusteringInput) => Promise<TopicWindowClusteringResult>;

/** Topic clustering held in process: every text fits no topic unless a test scripts an answer. */
export class MemoryEvaluationTopicsChannel implements EvaluationTopics {
  readonly calls: TopicWindowClusteringInput[] = [];
  #answer: Answer = async (input) => ({
    kind: "clustered",
    mode: "first",
    assignments: input.texts.map(() => null),
    topics: [],
    costUsd: 0,
    embeddingsModel: "memory",
  });

  static create(): MemoryEvaluationTopicsChannel {
    return new MemoryEvaluationTopicsChannel();
  }

  private constructor() {}

  answerWith(answer: Answer): void {
    this.#answer = answer;
  }

  async clusterWindow(input: TopicWindowClusteringInput): Promise<TopicWindowClusteringResult> {
    this.calls.push(input);
    return this.#answer(input);
  }
}
