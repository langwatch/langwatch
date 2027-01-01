import type { Cluster, Redis } from "ioredis";

import type { RetentionRewriteLeaseRepository } from "../retention-rewrite-lease.repository.ts";

/** Only what this lease calls. */
export type RetentionRewriteLeaseRedis = Pick<Redis | Cluster, "set" | "eval">;

const LEASE_KEY = "data-retention:rewrite-lease:shared";
/** The shared client keeps a call waiting while it reconnects; the lease gives up sooner. */
const ANSWER_MS = 5_000;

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
    answerMs = ANSWER_MS,
  }: {
    redis: RetentionRewriteLeaseRedis;
    key?: string;
    answerMs?: number;
  }): RedisRetentionRewriteLeaseRepository {
    return new RedisRetentionRewriteLeaseRepository(redis, key, answerMs);
  }

  private constructor(
    private readonly redis: RetentionRewriteLeaseRedis,
    private readonly key: string,
    private readonly answerMs: number,
  ) {}

  async acquire({ holder, ttlMs }: { holder: string; ttlMs: number }): Promise<boolean> {
    const asked = this.redis.set(this.key, holder, "PX", ttlMs, "NX");
    try {
      return (await this.#inTime(asked)) === "OK";
    } catch (error) {
      // The call may still reach Redis later: a lease taken then has no user, so it is given back.
      void asked
        .then((answer) => (answer === "OK" ? this.#giveBack({ holder }) : undefined))
        .catch(() => undefined);
      throw error;
    }
  }

  async release({ holder }: { holder: string }): Promise<void> {
    await this.#inTime(this.#giveBack({ holder }));
  }

  #giveBack({ holder }: { holder: string }): Promise<unknown> {
    return this.redis.eval(RELEASE_SCRIPT, 1, this.key, holder);
  }

  async #inTime<Answer>(call: Promise<Answer>): Promise<Answer> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(`Redis did not answer within ${this.answerMs} ms`)),
        this.answerMs,
      );
    });
    try {
      return await Promise.race([call, late]);
    } finally {
      clearTimeout(timer);
    }
  }
}
