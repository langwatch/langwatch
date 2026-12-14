/**
 * Which settings a run hands the judge, as a pure rule both the runner and a
 * monitor's pre-save check read. The caller supplies the operator's rollback switch.
 */
import { evaluatorTypeAliasOfVersion } from "@langwatch/evaluator-contract";

import type { EvaluatorSettingsSource } from "./evaluation.responses.ts";

const CONFIG_METADATA_KEYS = new Set(["evaluatorType", "settings"]);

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
  if (!config) return { settings: parameters, source: "monitor-parameters" };

  const nested = config.settings;
  if (nested && typeof nested === "object" && Object.keys(nested).length > 0) {
    return { settings: Object.fromEntries(Object.entries(nested)), source: "config-settings" };
  }

  if (recoveryDisabled || evaluatorRecordType !== "evaluator") {
    return { settings: parameters, source: "monitor-parameters" };
  }

  const recovered = Object.fromEntries(
    Object.entries(config).filter(([key]) => !CONFIG_METADATA_KEYS.has(key)),
  );
  if (Object.keys(recovered).length === 0) {
    return { settings: parameters, source: "monitor-parameters" };
  }

  return { settings: recovered, source: "top-level-recovery" };
}
