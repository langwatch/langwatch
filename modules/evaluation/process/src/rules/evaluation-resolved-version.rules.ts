/** Which engine and version of its evaluator a monitor runs, as it was read. Pure. */
import { resolveEvaluatorEngine } from "@langwatch/evaluation-contract";
import { readEvaluatorEngine, type EvaluatorEngine } from "@langwatch/evaluator-contract";
import { isDecisionModelId } from "@langwatch/model-provider-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";

/** The engine and version a monitor that was read resolved; absent before the monitor is read. */
export type ResolvedEvaluatorVersion = {
  evaluatorType: string;
  evaluatorVersion: number | null;
  engine: EvaluatorEngine | null;
};

/** The engine and version number of the evaluator version the monitor read. */
export function resolvedVersionOf(
  monitor: Pick<MonitorWithEvaluator, "evaluator" | "checkType" | "parameters">,
): ResolvedEvaluatorVersion {
  const { evaluator } = monitor;
  // A monitor with no evaluator row reads as a built-in evaluator on its own check type.
  const reading = readEvaluatorEngine({
    ...(evaluator ?? {
      type: "evaluator",
      config: { evaluatorType: monitor.checkType, settings: monitor.parameters },
    }),
    isDecisionModel: isDecisionModelId,
  });
  return {
    evaluatorType: resolveEvaluatorEngine({
      config: evaluator?.config,
      checkType: monitor.checkType,
      evaluator,
    }),
    evaluatorVersion: evaluator?.version ?? null,
    engine: reading.kind === "engine" ? reading.engine : null,
  };
}
