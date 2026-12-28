import type {
  EvaluationMediaLinkChannel,
  EvaluationMediaLinkRead,
} from "../evaluation-media-link.channel.ts";

/** Addresses in memory: a seeded one answers its bytes, any other is not available. */
export class MemoryEvaluationMediaLinkChannel implements EvaluationMediaLinkChannel {
  readonly asked: string[] = [];

  private constructor(
    private readonly answers: Readonly<Record<string, { mediaType: string; bytes: Uint8Array }>>,
  ) {}

  static create(
    answers: Readonly<Record<string, { mediaType: string; bytes: Uint8Array }>> = {},
  ): MemoryEvaluationMediaLinkChannel {
    return new MemoryEvaluationMediaLinkChannel(answers);
  }

  async read({
    url,
    maxBytes,
  }: {
    url: string;
    maxBytes: number;
  }): Promise<EvaluationMediaLinkRead> {
    this.asked.push(url);
    const answer = this.answers[url];
    if (!answer) return { kind: "not_available" };
    return answer.bytes.byteLength > maxBytes ? { kind: "too_large" } : { kind: "read", ...answer };
  }
}
