import { nowInstant } from "@langwatch/time";

import {
  type GatewayModelsOrgLimitDecision,
  GatewayModelsOrgLimitRepository,
} from "../gateway-models-org-limit.repository.ts";

/** The Redis limiter's memory twin: one fixed window per organisation, held in this process. */
export class MemoryGatewayModelsOrgLimitRepository extends GatewayModelsOrgLimitRepository {
  static create(): MemoryGatewayModelsOrgLimitRepository {
    return new MemoryGatewayModelsOrgLimitRepository();
  }

  readonly #windows = new Map<string, { used: number; resetAt: number }>();

  private constructor() {
    super();
  }

  count({
    organizationId,
    requests,
    seconds,
  }: {
    organizationId: string;
    requests: number;
    seconds: number;
  }): Promise<GatewayModelsOrgLimitDecision> {
    const now = nowInstant().epochMilliseconds;
    const open = this.#windows.get(organizationId);
    const window = open && open.resetAt > now ? open : { used: 0, resetAt: now + seconds * 1000 };
    window.used += 1;
    this.#windows.set(organizationId, window);
    return Promise.resolve({ allowed: window.used <= requests });
  }
}
