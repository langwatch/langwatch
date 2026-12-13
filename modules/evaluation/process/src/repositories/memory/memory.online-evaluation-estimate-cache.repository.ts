import { nowInstant } from "@langwatch/time";

import type { OnlineEvaluationEstimateCacheRepository } from "../online-evaluation-estimate-cache.repository.ts";

/** The Redis cache in one process, with a clock a test moves; a refusing twin is unreachable. */
export class MemoryOnlineEvaluationEstimateCacheRepository implements OnlineEvaluationEstimateCacheRepository {
  readonly #entries = new Map<string, { value: string; expiresAtMs: number }>();

  private constructor(
    private readonly nowMs: () => number,
    private readonly refuse: boolean,
  ) {}

  static create({
    nowMs = () => nowInstant().epochMilliseconds,
    refuse = false,
  }: {
    nowMs?: () => number;
    refuse?: boolean;
  } = {}): MemoryOnlineEvaluationEstimateCacheRepository {
    return new MemoryOnlineEvaluationEstimateCacheRepository(nowMs, refuse);
  }

  find({ key }: Readonly<{ key: string }>): Promise<unknown> {
    if (this.refuse) return Promise.reject(new Error("estimate cache unreachable"));
    const entry = this.#entries.get(key);
    if (!entry || entry.expiresAtMs <= this.nowMs()) return Promise.resolve(null);
    return Promise.resolve(JSON.parse(entry.value) as unknown);
  }

  save({
    key,
    value,
    ttlSeconds,
  }: Readonly<{ key: string; value: unknown; ttlSeconds: number }>): Promise<void> {
    if (this.refuse) return Promise.reject(new Error("estimate cache unreachable"));
    this.#entries.set(key, {
      value: JSON.stringify(value),
      expiresAtMs: this.nowMs() + ttlSeconds * 1000,
    });
    return Promise.resolve();
  }

  /** How many entries are held, expired ones included. */
  get size(): number {
    return this.#entries.size;
  }
}
