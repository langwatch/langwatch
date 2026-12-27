import { AnnotationApi } from "@langwatch/annotation-contract";
import { GatewayApi } from "@langwatch/gateway-contract";
import type { BoundApis } from "@langwatch/process";

/** Every channel evaluator holds, as the container hands them to the module class. */
export interface EvaluatorChannels {
  /** Answers which gateway guardrails a save of an evaluator would stop. */
  readonly guardrails: Pick<GatewayApi, "findGuardrailsStoppedBy">;
  /** What a correction says now, which an example made from it keeps (ADR-283). */
  readonly corrections: Pick<AnnotationApi, "getById">;
}

/**
 * Both tiers bind the gateway and the corrections: a binding is to a module, not a store, and is
 * no peer (record §5), as gateway and annotation both reach evaluator.
 */
export class BoundEvaluatorChannels {
  static readonly requires = [] as const;
  static readonly binds = { guardrails: GatewayApi, corrections: AnnotationApi } as const;

  static create({
    bound,
  }: {
    bound: BoundApis<typeof BoundEvaluatorChannels.binds>;
  }): EvaluatorChannels {
    return { guardrails: bound.guardrails, corrections: bound.corrections };
  }
}
