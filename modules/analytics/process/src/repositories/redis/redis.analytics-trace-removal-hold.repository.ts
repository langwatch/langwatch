import type { StoreClients } from "@langwatch/process-stores/members";

import { AnalyticsTraceRemovalHoldRepository } from "../analytics-trace-removal-hold.repository.ts";

/** One hash tag for every project, so a cluster answers a read over many of them in one MGET. */
function keyOf(projectId: string): string {
  return `analytics:{trace-removal-hold}:${projectId}`;
}

/** Only what the hold calls. */
export type AnalyticsTraceRemovalHoldRedis = Pick<StoreClients["redis"], "set" | "mget">;

/** One key per held project in the deployment's Redis, so every replica sees it; it expires. */
export class RedisAnalyticsTraceRemovalHoldRepository extends AnalyticsTraceRemovalHoldRepository {
  private constructor(private readonly redis: AnalyticsTraceRemovalHoldRedis) {
    super();
  }

  static create({
    redis,
  }: {
    redis: AnalyticsTraceRemovalHoldRedis;
  }): RedisAnalyticsTraceRemovalHoldRepository {
    return new RedisAnalyticsTraceRemovalHoldRepository(redis);
  }

  async hold({ projectIds, ms }: { projectIds: readonly string[]; ms: number }): Promise<void> {
    await Promise.all(
      projectIds.map((projectId) => this.redis.set(keyOf(projectId), "1", "PX", ms)),
    );
  }

  async findHeld({ projectIds }: { projectIds: readonly string[] }): Promise<string[]> {
    if (projectIds.length === 0) return [];
    const held = await this.redis.mget(...projectIds.map(keyOf));
    return projectIds.filter((_, index) => typeof held[index] === "string");
  }
}
