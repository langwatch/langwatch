import type { RedisConnection } from "@langwatch/redis-client";

import { PlusAddressDecisionClaimRepository } from "../plus-address-decision-claim.repository.ts";

const PREFIX = "organization:plus-address-decision:";
/** Past the signature's five minutes, so a replay inside them always meets the claim. */
const KEEP_SECONDS = 10 * 60;

/** The claimed nonces in process Redis: one SET .. NX EX per signed change. */
export class RedisPlusAddressDecisionClaimRepository extends PlusAddressDecisionClaimRepository {
  private constructor(private readonly redis: RedisConnection) {
    super();
  }

  static create(redis: RedisConnection): RedisPlusAddressDecisionClaimRepository {
    return new RedisPlusAddressDecisionClaimRepository(redis);
  }

  async claim({ nonce }: { nonce: string }): Promise<boolean> {
    return (
      (await this.redis.set(`${PREFIX}${nonce}`, "claimed", "EX", KEEP_SECONDS, "NX")) === "OK"
    );
  }
}
