/**
 * Which settings a run hands the judge, as a pure rule both the runner and a
 * monitor's pre-save check read. The caller supplies the operator's rollback switch.
 */
import { evaluatorOwnSettingsOf, evaluatorTypeAliasOfVersion } from "@langwatch/evaluator-contract";

import type { EvaluatorSettingsSource } from "./evaluation.responses.ts";

/**
 * The `evaluatorType` a run calls: the resolved version's legacy name, else its engine's alias
 * (ADR-234), else `checkType`. Without the evaluator row only the config's name is read.
 */
export function resolveEvaluatorEngine({
  config,
  checkType,
  evaluator,
}: {
  config: unknown;
  checkType: string;
  evaluator?: {
    id: string;
    type: string;
    workflowId?: string | null;
    engine?: unknown;
  } | null;
}): string {
  const alias = evaluatorTypeAliasOfVersion({
    type: evaluator?.type ?? "evaluator",
    config,
    engine: evaluator?.engine,
    evaluatorId: evaluator?.id,
    workflowId: evaluator?.workflowId,
  });
  return alias.kind === "alias" ? alias.evaluatorType : checkType;
}

/** Nested settings win; a saved evaluator's top-level keys are recovered unless switched off. */
export function resolveEvaluatorEffectiveSettings({
  config,
  parameters,
  evaluatorRecordType,
  recoveryDisabled,
}: {
  config: Record<string, unknown> | null | undefined;
  parameters: Record<string, unknown> | null | undefined;
  evaluatorRecordType: string | null | undefined;
  recoveryDisabled?: boolean | undefined;
}): {
  settings: Record<string, unknown> | null | undefined;
  source: EvaluatorSettingsSource;
} {
  const own = evaluatorOwnSettingsOf(config);
  if (own.kind === "nested") return { settings: own.settings, source: "config-settings" };
  if (own.kind === "top_level" && !recoveryDisabled && evaluatorRecordType === "evaluator") {
    return { settings: own.settings, source: "top-level-recovery" };
  }
  return { settings: parameters, source: "monitor-parameters" };
}
