import { AnnotationApi } from "@langwatch/annotation-contract";
import type { BoundApis } from "@langwatch/process";

/** Every channel evaluator holds, as the container hands them to the module class. */
export interface EvaluatorChannels {
  /** What a correction says now, which an example made from it keeps (ADR-283). */
  readonly corrections: Pick<AnnotationApi, "getById">;
}

/**
 * Both tiers bind the corrections: the binding is to a module, not a store, and is no peer
 * (record §5), as annotation reaches evaluator back through trace.
 */
export class BoundEvaluatorChannels {
  static readonly requires = [] as const;
  static readonly binds = { corrections: AnnotationApi } as const;

  static create({
    bound,
  }: {
    bound: BoundApis<typeof BoundEvaluatorChannels.binds>;
  }): EvaluatorChannels {
    return { corrections: bound.corrections };
  }
}
