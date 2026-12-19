import type { MonitorApi } from "@langwatch/monitor-contract";

import type { EvaluationDailyCapService } from "./evaluation-daily-cap.service.ts";

type OnlineEvaluationSpendHoldDeps = Readonly<{
  monitors: Pick<MonitorApi, "findById">;
  dailyCap: Pick<EvaluationDailyCapService, "charge">;
}>;

/**
 * Holds a fixed amount of an online evaluation's daily cap for work done on its behalf, such as
 * an Ask Langy investigation (ADR-264). A monitor the project no longer has holds nothing.
 */
export class OnlineEvaluationSpendHoldService {
  static create(deps: OnlineEvaluationSpendHoldDeps): OnlineEvaluationSpendHoldService {
    return new OnlineEvaluationSpendHoldService(deps);
  }

  private constructor(private readonly deps: OnlineEvaluationSpendHoldDeps) {}

  async hold({
    projectId,
    monitorId,
    usd,
    spendId,
  }: {
    projectId: string;
    monitorId: string;
    usd: number;
    spendId: string;
  }): Promise<{ held: boolean }> {
    const monitor = await this.deps.monitors.findById({ projectId, id: monitorId });
    if (!monitor) return { held: false };
    const held = await this.deps.dailyCap.charge({ projectId, monitor, usd, spendId });
    return { held };
  }
}
