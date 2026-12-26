import type { RateLimiter } from "@langwatch/process-stores";

import {
  type GatewayModelsOrgLimitDecision,
  GatewayModelsOrgLimitRepository,
} from "../gateway-models-org-limit.repository.ts";

const KEY_PREFIX = "gateway_langwatch_models_org:";

/** The process's Redis-backed limiter, so every app replica counts one window per organisation. */
export class RedisGatewayModelsOrgLimitRepository extends GatewayModelsOrgLimitRepository {
  static create({ limiter }: { limiter: RateLimiter }): RedisGatewayModelsOrgLimitRepository {
    return new RedisGatewayModelsOrgLimitRepository(limiter);
  }

  private constructor(private readonly limiter: RateLimiter) {
    super();
  }

  async count({
    organizationId,
    requests,
    seconds,
  }: {
    organizationId: string;
    requests: number;
    seconds: number;
  }): Promise<GatewayModelsOrgLimitDecision> {
    const decision = await this.limiter.check(`${KEY_PREFIX}${organizationId}`, {
      requests,
      seconds,
    });
    return { allowed: decision.allowed };
  }
}
