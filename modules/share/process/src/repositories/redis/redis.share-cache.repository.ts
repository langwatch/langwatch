import { createLogger } from "@langwatch/observability";
import type IORedis from "ioredis";
import type { Cluster } from "ioredis";

import type { ShareCacheRepository } from "../share-cache.repository.ts";

const logger = createLogger("langwatch:share-cache");
const VIEW_KEY_PREFIX = "share_view:";
const PAYLOAD_KEY_PREFIX = "shared_trace:";
const VIEW_WINDOW_SECONDS = 30 * 60;
const PAYLOAD_TTL_SECONDS = 60;
const HOLD_KEY_PREFIX = "shared_trace_hold:";
/** Outlives a payload cached just before the hold and the removal's own write landing. */
const PAYLOAD_HOLD_SECONDS = 2 * PAYLOAD_TTL_SECONDS;

export class RedisShareCacheRepository implements ShareCacheRepository {
  readonly #redis: IORedis | Cluster | null;

  static create(options: { redis: IORedis | Cluster | null }): RedisShareCacheRepository {
    return new RedisShareCacheRepository(options.redis);
  }

  private constructor(redis: IORedis | Cluster | null) {
    this.#redis = redis;
  }

  async hasViewing({
    shareId,
    viewerKey,
  }: {
    shareId: string;
    viewerKey: string;
  }): Promise<boolean> {
    if (!this.#redis) {
      return false;
    }

    try {
      return (await this.#redis.get(`${VIEW_KEY_PREFIX}${shareId}:${viewerKey}`)) !== null;
    } catch (error) {
      logger.warn(
        { shareId, error },
        "share view dedupe unavailable; counting this open as a new viewing",
      );
      return false;
    }
  }

  async recordViewing({
    shareId,
    viewerKey,
  }: {
    shareId: string;
    viewerKey: string;
  }): Promise<void> {
    if (!this.#redis) {
      return;
    }

    try {
      await this.#redis.set(
        `${VIEW_KEY_PREFIX}${shareId}:${viewerKey}`,
        "1",
        "EX",
        VIEW_WINDOW_SECONDS,
      );
    } catch (error) {
      logger.warn(
        { shareId, error },
        "share view dedupe unavailable; this viewer's refresh will count as a new viewing",
      );
    }
  }

  async findPayload(key: string): Promise<unknown> {
    if (!this.#redis) {
      return null;
    }

    try {
      const raw = await this.#redis.get(`${PAYLOAD_KEY_PREFIX}${key}`);
      return raw ? JSON.parse(raw) : null;
    } catch (error) {
      logger.warn({ error }, "shared trace cache read failed; assembling");
      return null;
    }
  }

  async setPayload(key: string, payload: unknown): Promise<void> {
    if (!this.#redis) {
      return;
    }

    try {
      await this.#redis.set(
        `${PAYLOAD_KEY_PREFIX}${key}`,
        JSON.stringify(payload),
        "EX",
        PAYLOAD_TTL_SECONDS,
      );
    } catch (error) {
      logger.warn({ error }, "shared trace cache write failed");
    }
  }

  /** Throws when Redis refuses, so the removal's subscriber retries rather than serve stale. */
  async holdPayloads(tokens: readonly string[]): Promise<void> {
    const redis = this.#redis;
    if (!redis) {
      return;
    }

    await Promise.all(
      tokens.map((token) =>
        redis.set(`${HOLD_KEY_PREFIX}${token}`, "1", "EX", PAYLOAD_HOLD_SECONDS),
      ),
    );
  }

  async isPayloadHeld(token: string): Promise<boolean> {
    if (!this.#redis) {
      return false;
    }

    try {
      return (await this.#redis.get(`${HOLD_KEY_PREFIX}${token}`)) !== null;
    } catch (error) {
      logger.warn({ error }, "shared trace hold read failed; assembling uncached");
      return true;
    }
  }
}
