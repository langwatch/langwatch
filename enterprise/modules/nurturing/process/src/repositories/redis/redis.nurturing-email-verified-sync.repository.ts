// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { RedisConnection } from "@langwatch/redis-client";

import {
  type EmailVerifiedSyncProgress,
  emailVerifiedSyncProgressSchema,
  type NurturingEmailVerifiedSyncRepository,
} from "../nurturing-email-verified-sync.repository.ts";

/** Only the commands this repository calls. */
export type NurturingEmailVerifiedSyncRedis = Pick<RedisConnection, "get" | "set">;

const PROGRESS_KEY = "nurturing:email-verified-sync:progress";
const LATER_RUNS_KEY = "nurturing:email-verified-sync:later-runs";

/** No expiry: an evicted key restarts the walk, or the count of runs stopped for later. */
export class RedisNurturingEmailVerifiedSyncRepository implements NurturingEmailVerifiedSyncRepository {
  readonly #redis: NurturingEmailVerifiedSyncRedis;

  static create({
    redis,
  }: Readonly<{
    redis: NurturingEmailVerifiedSyncRedis;
  }>): RedisNurturingEmailVerifiedSyncRepository {
    return new RedisNurturingEmailVerifiedSyncRepository(redis);
  }

  private constructor(redis: NurturingEmailVerifiedSyncRedis) {
    this.#redis = redis;
  }

  async getProgress(): Promise<EmailVerifiedSyncProgress> {
    const stored = await this.#redis.get(PROGRESS_KEY);
    if (!stored) return {};
    try {
      const parsed = emailVerifiedSyncProgressSchema.safeParse(JSON.parse(stored));
      return parsed.success ? parsed.data : {};
    } catch {
      return {};
    }
  }

  async saveProgress(progress: EmailVerifiedSyncProgress): Promise<void> {
    await this.#redis.set(PROGRESS_KEY, JSON.stringify(progress));
  }

  async getLaterRuns(): Promise<number> {
    return Number(await this.#redis.get(LATER_RUNS_KEY)) || 0;
  }

  async saveLaterRuns(runs: number): Promise<void> {
    await this.#redis.set(LATER_RUNS_KEY, String(runs));
  }
}
