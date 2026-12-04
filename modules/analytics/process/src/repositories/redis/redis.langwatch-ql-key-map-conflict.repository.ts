import type { StoreClients } from "@langwatch/process-stores/members";

import { LwqlKeyMapConflictRepository } from "../langwatch-ql-key-map-conflict.repository.ts";

const KEY = "lwql:key-map-conflicts";

/** Only what the markers call. */
export type LwqlKeyMapConflictRedis = Pick<StoreClients["redis"], "sadd" | "srem" | "smembers">;

/** The markers in the deployment's Redis; a set, so every process reads the same answer. */
export class RedisLwqlKeyMapConflictRepository extends LwqlKeyMapConflictRepository {
  private constructor(private readonly redis: LwqlKeyMapConflictRedis) {
    super();
  }

  static create({ redis }: { redis: LwqlKeyMapConflictRedis }): RedisLwqlKeyMapConflictRepository {
    return new RedisLwqlKeyMapConflictRepository(redis);
  }

  async mark({ organizationId }: { organizationId: string }): Promise<void> {
    await this.redis.sadd(KEY, organizationId);
  }

  async clear({ organizationId }: { organizationId: string }): Promise<void> {
    await this.redis.srem(KEY, organizationId);
  }

  findMarkedOrganizationIds(): Promise<string[]> {
    return this.redis.smembers(KEY);
  }
}
