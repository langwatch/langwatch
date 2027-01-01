import type { GatewayGuardrailDirectionCount } from "@langwatch/gateway-contract";
import { nowInstant } from "@langwatch/time";

import type { GatewayGuardrailRepository } from "../repositories/gateway-guardrail.repository.ts";

/** The staff read of the direction keys store beside their guardrails (ADR-202). */
export class GatewayGuardrailDirectionReadService {
  private constructor(
    private readonly repository: Pick<GatewayGuardrailRepository, "findDirectionCounts">,
  ) {}

  static create(
    repository: Pick<GatewayGuardrailRepository, "findDirectionCounts">,
  ): GatewayGuardrailDirectionReadService {
    return new GatewayGuardrailDirectionReadService(repository);
  }

  findCounts(): Promise<GatewayGuardrailDirectionCount[]> {
    return this.repository.findDirectionCounts({ now: nowInstant() });
  }
}
