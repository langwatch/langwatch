import { MonitorApi } from "@langwatch/monitor-contract";
import type { BoundApis } from "@langwatch/process";

/** Every channel the evaluator holds, as the container hands them to the module class. */
export interface EvaluatorChannels {
  /** The online evaluations that run an evaluator now, asked before its model changes. */
  readonly monitors: Pick<MonitorApi, "findRunningByEvaluator">;
}

/** Bound and no peer: monitor depends on the evaluator, and only answers a question here (§5). */
export class BoundEvaluatorChannels {
  static readonly requires = [] as const;
  static readonly binds = { monitors: MonitorApi } as const;

  static create({
    bound,
  }: {
    bound: BoundApis<typeof BoundEvaluatorChannels.binds>;
  }): EvaluatorChannels {
    return { monitors: bound.monitors };
  }
}
