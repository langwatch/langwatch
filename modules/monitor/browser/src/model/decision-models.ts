/** The decision models How to judge names, beside the project's own. Pure. */
import {
  canonicalModelId,
  LANGWATCH_DECISION_PREVIEWS,
  LANGWATCH_WRITTEN_MODEL_ID,
  type ModelPickerOption,
  ownDecisionModelPickerOptions,
} from "@langwatch/model-provider-contract";

/** LangWatch's hosted decision model, as a saved judge names it. */
export const HOSTED_DECISION_MODEL = {
  value: LANGWATCH_WRITTEN_MODEL_ID,
  label: "LangWatch Instant (preview)",
} as const;

export type DecisionModelOption = Readonly<{ value: string; label: string }>;

/**
 * The decision models as the shared picker's rows, each with the line Default models shows under
 * it. A model the catalogue does not describe reads by its name alone.
 */
export function decisionModelRowsOf(models: readonly DecisionModelOption[]): ModelPickerOption[] {
  const described = new Map<string, string | undefined>([
    ...LANGWATCH_DECISION_PREVIEWS.map((entry) => [entry.id, entry.description] as const),
    ...ownDecisionModelPickerOptions(models).map(
      (option) => [option.value, option.subtitle] as const,
    ),
  ]);
  return models.map(({ value, label }) => {
    const subtitle = described.get(canonicalModelId(value));
    return { value, label, ...(subtitle ? { subtitle } : {}) };
  });
}
