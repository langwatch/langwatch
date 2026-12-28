import { nowInstant } from "@langwatch/time";

import type { ShareCacheRepository } from "../share-cache.repository.ts";

const VIEW_WINDOW_MS = 30 * 60 * 1000;
const PAYLOAD_TTL_MS = 60 * 1000;
const PAYLOAD_HOLD_MS = 2 * PAYLOAD_TTL_MS;

/** The Redis viewer cache's memory twin: the same windows, held in this process. */
export class MemoryShareCacheRepository implements ShareCacheRepository {
  static create(): MemoryShareCacheRepository {
    return new MemoryShareCacheRepository();
  }

  readonly #viewings = new Map<string, number>();
  readonly #payloads = new Map<string, { payload: string; expiresAt: number }>();
  readonly #holds = new Map<string, number>();

  private constructor() {}

  hasViewing({ shareId, viewerKey }: { shareId: string; viewerKey: string }): Promise<boolean> {
    const until = this.#viewings.get(`${shareId}:${viewerKey}`);
    return Promise.resolve(until !== undefined && until > nowInstant().epochMilliseconds);
  }

  recordViewing({ shareId, viewerKey }: { shareId: string; viewerKey: string }): Promise<void> {
    this.#viewings.set(`${shareId}:${viewerKey}`, nowInstant().epochMilliseconds + VIEW_WINDOW_MS);
    return Promise.resolve();
  }

  findPayload(key: string): Promise<unknown> {
    const entry = this.#payloads.get(key);
    if (!entry || entry.expiresAt <= nowInstant().epochMilliseconds) return Promise.resolve(null);
    return Promise.resolve(JSON.parse(entry.payload));
  }

  setPayload(key: string, payload: unknown): Promise<void> {
    this.#payloads.set(key, {
      payload: JSON.stringify(payload),
      expiresAt: nowInstant().epochMilliseconds + PAYLOAD_TTL_MS,
    });
    return Promise.resolve();
  }

  holdPayloads(tokens: readonly string[]): Promise<void> {
    const until = nowInstant().epochMilliseconds + PAYLOAD_HOLD_MS;
    for (const token of tokens) this.#holds.set(token, until);
    return Promise.resolve();
  }

  isPayloadHeld(token: string): Promise<boolean> {
    const until = this.#holds.get(token);
    return Promise.resolve(until !== undefined && until > nowInstant().epochMilliseconds);
  }
}
