import { nowInstant } from "@langwatch/time";

import type { EvaluationConversationMarkRepository } from "../evaluation-conversation-mark.repository.ts";

/** The Redis marks in one process, with a clock a test moves and a way to lose every claim. */
export class MemoryEvaluationConversationMarkRepository implements EvaluationConversationMarkRepository {
  readonly #marks = new Map<string, { holder: string; expiresAtMs: number }>();

  private constructor(private readonly nowMs: () => number) {}

  static create({
    nowMs = () => nowInstant().epochMilliseconds,
  }: { nowMs?: () => number } = {}): MemoryEvaluationConversationMarkRepository {
    return new MemoryEvaluationConversationMarkRepository(nowMs);
  }

  claim({
    key,
    holder,
    ttlMs,
  }: Readonly<{ key: string; holder: string; ttlMs: number }>): Promise<string> {
    const mark = this.#marks.get(key);
    if (mark && mark.expiresAtMs > this.nowMs()) return Promise.resolve(mark.holder);
    this.#marks.set(key, { holder, expiresAtMs: this.nowMs() + ttlMs });
    return Promise.resolve(holder);
  }

  /** Drops every mark, as an evicted or flushed Redis would. */
  forgetAll(): void {
    this.#marks.clear();
  }
}
