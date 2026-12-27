import { GatewayApi } from "@langwatch/gateway-contract";
import type { BoundApis } from "@langwatch/process";

/** Every channel evaluator holds, as the container hands them to the module class. */
export interface EvaluatorChannels {
  /** Answers which gateway guardrails a save of an evaluator would stop. */
  readonly guardrails: Pick<GatewayApi, "findGuardrailsStoppedBy">;
}

/**
 * Both tiers bind the guardrails to gateway's API: a binding is no peer (record §5), so gateway
 * keeps depending on evaluator without a cycle.
 */
export class BoundEvaluatorChannels {
  static readonly requires = [] as const;
  static readonly binds = { guardrails: GatewayApi } as const;

  static create({
    bound,
  }: {
    bound: BoundApis<typeof BoundEvaluatorChannels.binds>;
  }): EvaluatorChannels {
    return { guardrails: bound.guardrails };
  }
}
