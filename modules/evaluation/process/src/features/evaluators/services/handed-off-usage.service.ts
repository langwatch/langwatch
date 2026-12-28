/**
 * Writes the provider usage an earlier release handed to the worker, when the ledger did not take
 * it on the call's own write (ADR-193).
 * Spec: modules/evaluation/specs/evaluation-provider-spend.feature
 */
import type { GatewayProviderUsage } from "@langwatch/gateway-contract";
import { createLogger, type Logger } from "@langwatch/observability";

import type { EvaluationProviderSpend } from "../../../channels/evaluation.channels.ts";

const NOT_WRITTEN = "handed-off provider usage not written to the ledger";

type HandedOffUsageDeps = Readonly<{
  spend: Pick<EvaluationProviderSpend, "recordProviderUsage">;
  logger?: Logger;
}>;

export class HandedOffUsageService {
  static create(deps: HandedOffUsageDeps): HandedOffUsageService {
    return new HandedOffUsageService(deps);
  }

  private readonly logger: Logger;

  private constructor(private readonly deps: HandedOffUsageDeps) {
    this.logger = deps.logger ?? createLogger("langwatch:evaluation:provider-spend");
  }

  /** One write: a throw is retried by the outbox, a refusal no retry can change is logged. */
  async write({ entry }: { entry: GatewayProviderUsage }): Promise<void> {
    const { status } = await this.deps.spend.recordProviderUsage(entry);
    if (status !== "recorded") this.logger.error({ ...entry, status }, NOT_WRITTEN);
  }
}
