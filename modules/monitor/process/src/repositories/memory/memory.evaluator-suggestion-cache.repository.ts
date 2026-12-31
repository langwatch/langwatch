import { nowInstant } from "@langwatch/time";

import type { EvaluatorSuggestionCacheRepository } from "../evaluator-suggestion-cache.repository.ts";

/** The Redis cache in one process, with a clock a test moves. */
export class MemoryEvaluatorSuggestionCacheRepository implements EvaluatorSuggestionCacheRepository {
  readonly #entries = new Map<string, { suggestions: readonly string[]; expiresAtMs: number }>();

  private constructor(private readonly nowMs: () => number) {}

  static create({
    nowMs = () => nowInstant().epochMilliseconds,
  }: { nowMs?: () => number } = {}): MemoryEvaluatorSuggestionCacheRepository {
    return new MemoryEvaluatorSuggestionCacheRepository(nowMs);
  }

  find({ projectId }: Readonly<{ projectId: string }>): Promise<readonly string[] | undefined> {
    const entry = this.#entries.get(projectId);
    const isKept = entry !== undefined && entry.expiresAtMs > this.nowMs();
    return Promise.resolve(isKept ? entry.suggestions : undefined);
  }

  save({
    projectId,
    suggestions,
    ttlSeconds,
  }: Readonly<{
    projectId: string;
    suggestions: readonly string[];
    ttlSeconds: number;
  }>): Promise<void> {
    this.#entries.set(projectId, {
      suggestions: [...suggestions],
      expiresAtMs: this.nowMs() + ttlSeconds * 1000,
    });
    return Promise.resolve();
  }
}
