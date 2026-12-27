import type { PiiDetectionOutcome, PiiDetectionRequest } from "@langwatch/evaluation-contract";

import type { PiiRedactionModelChannel } from "../pii-redaction-model.channel.ts";

/** Records every batch and answers, or fails, from a scripted queue; an empty queue refuses. */
export class MemoryPiiRedactionModelChannel implements PiiRedactionModelChannel {
  static create(input: { endpoint?: string | undefined } = {}): MemoryPiiRedactionModelChannel {
    return new MemoryPiiRedactionModelChannel(input.endpoint !== undefined);
  }

  readonly batches: PiiDetectionRequest[] = [];
  readonly #answers: (PiiDetectionOutcome | { failure: Error })[] = [];

  private constructor(private readonly configured: boolean) {}

  answerWith(outcome: PiiDetectionOutcome): void {
    this.#answers.push(outcome);
  }

  failWith(failure: Error): void {
    this.#answers.push({ failure });
  }

  async detect(input: PiiDetectionRequest): Promise<PiiDetectionOutcome> {
    this.batches.push(input);
    if (!this.configured) return { kind: "not_configured" };
    if (input.texts.length === 0) return { kind: "detected", results: [] };
    const answer = this.#answers.shift();
    if (!answer) throw new Error("no scripted model answer");
    if ("failure" in answer) throw answer.failure;
    return answer;
  }
}
