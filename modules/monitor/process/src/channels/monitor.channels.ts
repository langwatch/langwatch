import { EvaluationApi } from "@langwatch/evaluation-contract";
import type { BoundApis } from "@langwatch/process";

/** Every channel the monitor holds, as the container hands them to the module class. */
export interface MonitorChannels {
  /** The cost of an online evaluation, where one was estimated a moment ago. */
  readonly estimates: Pick<EvaluationApi, "findCachedOnlineEvaluationCosts">;
}

/** Bound and no peer: evaluation depends on the monitor, and only answers a question here (§5). */
export class BoundMonitorChannels {
  static readonly requires = [] as const;
  static readonly binds = { estimates: EvaluationApi } as const;

  static create({
    bound,
  }: {
    bound: BoundApis<typeof BoundMonitorChannels.binds>;
  }): MonitorChannels {
    return { estimates: bound.estimates };
  }
}
