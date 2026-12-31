import type { Cluster, Redis } from "ioredis";

import type { RetentionRewriteLeaseRepository } from "../retention-rewrite-lease.repository.ts";

/** Only what this lease calls. */
export type RetentionRewriteLeaseRedis = Pick<Redis | Cluster, "set" | "eval">;

const LEASE_KEY = "data-retention:rewrite-lease:shared";

/** Compares the holder first: a lease that ran out may be another's by now. */
const RELEASE_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
end
return 0
`;

/** A Redis failure is thrown, never read as a free or a taken lease. */
export class RedisRetentionRewriteLeaseRepository implements RetentionRewriteLeaseRepository {
  static create({
    redis,
    key = LEASE_KEY,
  }: {
    redis: RetentionRewriteLeaseRedis;
    key?: string;
  }): RedisRetentionRewriteLeaseRepository {
    return new RedisRetentionRewriteLeaseRepository(redis, key);
  }

  private constructor(
    private readonly redis: RetentionRewriteLeaseRedis,
    private readonly key: string,
  ) {}

  async acquire({ holder, ttlMs }: { holder: string; ttlMs: number }): Promise<boolean> {
    return (await this.redis.set(this.key, holder, "PX", ttlMs, "NX")) === "OK";
  }

  async release({ holder }: { holder: string }): Promise<void> {
    await this.redis.eval(RELEASE_SCRIPT, 1, this.key, holder);
  }
}
