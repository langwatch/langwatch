import { GatewayApi } from "@langwatch/gateway-contract";
import { MonitorApi } from "@langwatch/monitor-contract";
import type { BoundApis } from "@langwatch/process";

/** Every channel evaluator holds: the two modules whose checks run its versions and labels. */
export interface EvaluatorChannels {
  readonly monitors: Pick<MonitorApi, "list">;
  readonly guardrails: Pick<GatewayApi, "listGuardrails">;
}

/** Both modules depend on evaluator, so they are bound here and are no peers (record §5). */
export class BoundEvaluatorChannels {
  static readonly requires = [] as const;
  static readonly binds = { monitors: MonitorApi, guardrails: GatewayApi } as const;

  static create({
    bound,
  }: {
    bound: BoundApis<typeof BoundEvaluatorChannels.binds>;
  }): EvaluatorChannels {
    return { monitors: bound.monitors, guardrails: bound.guardrails };
  }
}
