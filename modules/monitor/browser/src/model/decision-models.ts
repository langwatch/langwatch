/** The decision models How to judge names, beside the project's own. Pure. */
import {
  findDecisionModel,
  isLangWatchDecisionModelId,
  isOfferedDecisionModel,
  LANGWATCH_WRITTEN_MODEL_ID,
} from "@langwatch/model-provider-contract";

/** LangWatch's hosted decision model, as a saved judge names it. */
export const HOSTED_DECISION_MODEL = {
  value: LANGWATCH_WRITTEN_MODEL_ID,
  label: "LangWatch Instant (preview)",
} as const;

export type DecisionModelOption = Readonly<{ value: string; label: string }>;

/**
 * How the picker names a saved model it does not list: LangWatch's own by its product name, a
 * model still offered by its catalog name and what it needs, any other as no longer offered.
 * Never the raw id, and never a retired model's vendor name.
 */
export function unofferedDecisionModelLabelOf(value: string): string {
  if (isLangWatchDecisionModelId(value)) return HOSTED_DECISION_MODEL.label;
  const entry = findDecisionModel(value);
  return entry && isOfferedDecisionModel(entry)
    ? `${entry.label} (needs a key)`
    : "Model no longer offered";
}
