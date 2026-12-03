import type { ModelCallContext } from "../../rules/pii-redaction-model.rules.ts";
import {
  type PiiModelChannel,
  type PiiRedactionModelOutcome,
  type PiiRedactionModelRequest,
} from "../pii-model.channel.ts";

/** Records every batch and answers from a scripted queue; an empty queue refuses by name. */
export class MemoryPiiModelChannel implements PiiModelChannel {
  static create(input: { endpoint?: string | undefined } = {}): MemoryPiiModelChannel {
    return new MemoryPiiModelChannel(input.endpoint !== undefined);
  }

  readonly batches: PiiRedactionModelRequest[] = [];
  readonly contexts: ModelCallContext[] = [];
  readonly #answers: PiiRedactionModelOutcome[] = [];

  private constructor(private readonly configured: boolean) {}

  answerWith(outcome: PiiRedactionModelOutcome): void {
    this.#answers.push(outcome);
  }

  async detect(
    input: PiiRedactionModelRequest,
    { context }: { context: ModelCallContext } = { context: "single" },
  ): Promise<PiiRedactionModelOutcome> {
    this.batches.push(input);
    this.contexts.push(context);
    if (!this.configured) return { kind: "not_configured" };
    if (input.texts.length === 0) return { kind: "detected", results: [] };
    const answer = this.#answers.shift();
    if (!answer) throw new Error("no scripted PII model answer");
    return answer;
  }
}
