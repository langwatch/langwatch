import { AnnotationApi } from "@langwatch/annotation-contract";
import { GatewayApi } from "@langwatch/gateway-contract";
import { MonitorApi } from "@langwatch/monitor-contract";
import type { BoundApis } from "@langwatch/process";

/** Every channel evaluator holds, as the container hands them to the module class. */
export interface EvaluatorChannels {
  /** What a correction says now, which an example made from it keeps (ADR-283). */
  readonly corrections: Pick<AnnotationApi, "getById">;
  /** The two modules whose checks run its versions and labels. */
  readonly monitors: Pick<MonitorApi, "list" | "findRunningByEvaluator">;
  /** Also answers which guardrails a save of an evaluator would stop. */
  readonly guardrails: Pick<GatewayApi, "listGuardrails" | "findGuardrailsStoppedBy">;
}

/**
 * Bound here and no peers (record §5): monitor and gateway depend on evaluator, and annotation
 * reaches it back through trace. Both tiers bind the modules, not a store.
 */
export class BoundEvaluatorChannels {
  static readonly requires = [] as const;
  static readonly binds = {
    corrections: AnnotationApi,
    monitors: MonitorApi,
    guardrails: GatewayApi,
  } as const;

  static create({
    bound,
  }: {
    bound: BoundApis<typeof BoundEvaluatorChannels.binds>;
  }): EvaluatorChannels {
    const { corrections, monitors, guardrails } = bound;
    return { corrections, monitors, guardrails };
  }
}
