/** The decision models How to judge names, beside the project's own. Pure. */
import {
  canonicalModelId,
  findDecisionModel,
  isLangWatchDecisionModelId,
  isOfferedDecisionModel,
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

/** `onlyIfPicked`: a person may pick it, nothing starts on it (`DecisionModelChoice`). */
export type DecisionModelOption = Readonly<{
  value: string;
  label: string;
  onlyIfPicked?: true | undefined;
}>;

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

/** The models to list: the project's own, and the saved one last when it is not among them. */
export function decisionModelsListedOf({
  models,
  saved,
}: {
  models: readonly DecisionModelOption[];
  saved: string;
}): readonly DecisionModelOption[] {
  if (!saved || models.some((model) => model.value === saved)) return models;
  return [...models, { value: saved, label: unofferedDecisionModelLabelOf(saved) }];
}
