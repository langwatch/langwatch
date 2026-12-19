import { nowInstant } from "@langwatch/time";

type Entry<T> = { value: T; expiresAt: number };

/**
 * One value per project, kept for `ttlMs`. Concurrent misses of one project share one read
 * (ADR-177); a failed read is not kept, so the next call reads again. A read that started
 * before a `clear` answers its caller but is not kept, so it cannot bring back what a write ended.
 */
export class ProjectLookupCacheService<T> {
  static create<T>(input: {
    ttlMs: number;
    now?: () => number;
    /** Whether an answer is kept; one it refuses is read again on the next call. */
    keeps?: (value: T) => boolean;
  }): ProjectLookupCacheService<T> {
    return new ProjectLookupCacheService<T>(
      input.ttlMs,
      input.now ?? (() => nowInstant().epochMilliseconds),
      input.keeps ?? (() => true),
    );
  }

  readonly #entries = new Map<string, Entry<T>>();
  readonly #inFlight = new Map<string, Promise<T>>();
  #generation = 0;

  private constructor(
    private readonly ttlMs: number,
    private readonly now: () => number,
    private readonly keeps: (value: T) => boolean,
  ) {}

  /** The project's cached value, or `read`'s answer, shared with every read already waiting. */
  get(projectId: string, read: () => Promise<T>): Promise<T> {
    const cached = this.#entries.get(projectId);
    if (cached && cached.expiresAt > this.now()) return Promise.resolve(cached.value);

    const pending = this.#inFlight.get(projectId);
    if (pending) return pending;
    const lookup = this.#readAndKeep(projectId, read).finally(() => {
      if (this.#inFlight.get(projectId) === lookup) this.#inFlight.delete(projectId);
    });
    this.#inFlight.set(projectId, lookup);
    return lookup;
  }

  clear(): void {
    this.#generation += 1;
    this.#entries.clear();
    this.#inFlight.clear();
  }

  async #readAndKeep(projectId: string, read: () => Promise<T>): Promise<T> {
    this.#entries.delete(projectId);
    const generation = this.#generation;
    const value = await read();
    if (generation === this.#generation && this.keeps(value)) {
      this.#entries.set(projectId, { value, expiresAt: this.now() + this.ttlMs });
    }
    return value;
  }
}
