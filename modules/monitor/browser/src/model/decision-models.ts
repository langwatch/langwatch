/** The decision models How to judge names, beside the project's own. Pure. */
import {
  isLangWatchDecisionModelId,
  LANGWATCH_WRITTEN_MODEL_ID,
} from "@langwatch/model-provider-contract";

/** LangWatch's hosted decision model, as a saved judge names it. */
export const HOSTED_DECISION_MODEL = {
  value: LANGWATCH_WRITTEN_MODEL_ID,
  label: "LangWatch Instant (preview)",
} as const;

export type DecisionModelOption = Readonly<{ value: string; label: string }>;

/**
 * How the picker names a saved model it does not offer: LangWatch's own by its product name, any
 * other as no longer offered, never by its raw id.
 */
export function unofferedDecisionModelLabelOf(value: string): string {
  return isLangWatchDecisionModelId(value)
    ? HOSTED_DECISION_MODEL.label
    : "Model no longer offered";
}
