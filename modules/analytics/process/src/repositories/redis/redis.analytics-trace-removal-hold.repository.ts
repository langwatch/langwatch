import type { StoreClients } from "@langwatch/process-stores/members";

import { AnalyticsTraceRemovalHoldRepository } from "../analytics-trace-removal-hold.repository.ts";

function keyOf(projectId: string): string {
  return `analytics:trace-removal-hold:${projectId}`;
}

/** Only what the hold calls. */
export type AnalyticsTraceRemovalHoldRedis = Pick<StoreClients["redis"], "set" | "get">;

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
    const held = await Promise.all(projectIds.map((projectId) => this.redis.get(keyOf(projectId))));
    return projectIds.filter((_, index) => held[index] !== null);
  }
}
