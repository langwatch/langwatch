import { nowInstant } from "@langwatch/time";

import { type KeptPieceAnswer, PiiPieceAnswerRepository } from "../pii-piece-answer.repository.ts";

const MAX_HELD = 10_000;

/** One process's answers, for a boot with no Redis and for every test; expiry follows `now`. */
export class MemoryPiiPieceAnswerRepository extends PiiPieceAnswerRepository {
  readonly #entries = new Map<string, { value: string; until: number }>();

  private constructor(private readonly now: () => number) {
    super();
  }

  static create(options: { now?: () => number } = {}): MemoryPiiPieceAnswerRepository {
    return new MemoryPiiPieceAnswerRepository(
      options.now ?? (() => nowInstant().epochMilliseconds),
    );
  }

  findValues({ keys }: { keys: readonly string[] }): Promise<KeptPieceAnswer[]> {
    const found: KeptPieceAnswer[] = [];
    for (const key of keys) {
      const entry = this.#entries.get(key);
      if (entry && entry.until > this.now()) found.push({ key, value: entry.value });
      else this.#entries.delete(key);
    }
    return Promise.resolve(found);
  }

  setValues({
    entries,
    ttlMs,
  }: {
    entries: readonly KeptPieceAnswer[];
    ttlMs: number;
  }): Promise<number> {
    for (const { key, value, onlyIfAbsent } of entries) {
      const held = this.#entries.get(key);
      if (onlyIfAbsent && held && held.until > this.now()) continue;
      this.#entries.delete(key);
      if (this.#entries.size >= MAX_HELD) {
        const oldest = this.#entries.keys().next().value;
        if (oldest !== void 0) this.#entries.delete(oldest);
      }
      this.#entries.set(key, { value, until: this.now() + Math.max(1, Math.floor(ttlMs)) });
    }
    return Promise.resolve(entries.length);
  }
}
