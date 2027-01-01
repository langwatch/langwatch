/** The decision models How to judge names, beside the project's own. Pure. */
import {
  canonicalModelId,
  decisionModelPickerTitle,
  findDecisionModel,
  isLangWatchDecisionModelId,
  isLangWatchJudgeModelId,
  isOfferedDecisionModel,
  isJudgeRoutedModelId,
  LANGWATCH_DECISION_MODEL_ID,
  LANGWATCH_DECISION_PREVIEWS,
  LANGWATCH_EVALS_MODEL_ID,
  LANGWATCH_JUDGE_MODEL_ID,
  LANGWATCH_MODEL_CLAIMS,
  modelDisplayLabel,
  type ModelPickerOption,
  ownDecisionModelPickerOptions,
} from "@langwatch/model-provider-contract";
import type { JudgeDraft } from "@langwatch/monitor-contract/draft";

/** LangWatch's hosted decision model, as a new judge names it. */
export const HOSTED_DECISION_MODEL = {
  value: LANGWATCH_DECISION_MODEL_ID,
  label: "LangWatch Instant (preview)",
} as const;

/** LangWatch's hosted judge, which an LLM judge picks; also what an older saved id runs. */
export const EVALS_JUDGE_MODEL = {
  value: LANGWATCH_EVALS_MODEL_ID,
  label: "LangWatch Evals (preview)",
  description: LANGWATCH_MODEL_CLAIMS.evals,
} as const;

/** LangWatch's own judge model, which an LLM judge picks where the organization has it. */
export const LANGWATCH_JUDGE_MODEL = {
  value: LANGWATCH_JUDGE_MODEL_ID,
  label: "LangWatch Judge (preview)",
  description: LANGWATCH_MODEL_CLAIMS.judge,
} as const;

/** Said where a judge is saved on it and the organization does not have it. */
export const LANGWATCH_JUDGE_OFF = `${LANGWATCH_JUDGE_MODEL.label} is not turned on for this organization. Pick another model.`;

/** The mark every decision model's id carries after its provider. */
const DECISION_MODEL_MARK = "/decisions:";

const RETIRED_NAME = "Model no longer offered";

/** Whether a stored id names a decision model we stopped offering, or one we do not know. */
export function isRetiredModel(modelId: string): boolean {
  const decision = findDecisionModel(modelId);
  return decision ? !isOfferedDecisionModel(decision) : modelId.includes(DECISION_MODEL_MARK);
}

/**
 * A model's name wherever a person reads it: LangWatch's own by the model that answers under the
 * stored id, others bare, and a retired decision model without its name or vendor.
 */
export function modelNameOf({
  modelId,
  isJudgeRouted,
}: {
  modelId: string;
  /** Whether LangWatch's judge router answers for the organization. */
  isJudgeRouted: boolean;
}): string {
  if (isRetiredModel(modelId)) return RETIRED_NAME;
  if (isLangWatchJudgeModelId(modelId)) return LANGWATCH_JUDGE_MODEL.label;
  if (isLangWatchDecisionModelId(modelId)) {
    const isEvals = isJudgeRouted && isJudgeRoutedModelId(modelId);
    return isEvals ? EVALS_JUDGE_MODEL.label : HOSTED_DECISION_MODEL.label;
  }
  const decision = findDecisionModel(modelId);
  if (decision) return decisionModelPickerTitle(decision);
  return modelDisplayLabel({ fullModelId: modelId }) || modelId;
}

/** The name of the model a judge calls. */
export function judgeModelNameOf({
  judge,
  isJudgeRouted,
}: {
  judge: Pick<JudgeDraft, "engine" | "decisionModel" | "llmModel">;
  isJudgeRouted: boolean;
}): string {
  const modelId = judge.engine === "decision" ? judge.decisionModel : judge.llmModel;
  return modelNameOf({ modelId, isJudgeRouted });
}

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
    // The older id is listed only where the judge router answers it (see below).
    const id = isJudgeRoutedModelId(value) ? EVALS_JUDGE_MODEL.value : canonicalModelId(value);
    const subtitle = described.get(id);
    return { value, label, ...(subtitle ? { subtitle } : {}) };
  });
}

/**
 * How the picker names a saved model it does not list: LangWatch's own by its product name, a
 * model still offered by its catalog name and what it needs, any other as no longer offered.
 * Never the raw id, and never a retired model's vendor name.
 */
export function unofferedDecisionModelLabelOf({
  value,
  isJudgeRouted,
}: {
  value: string;
  /** Whether LangWatch's judge router answers for the organization. */
  isJudgeRouted: boolean;
}): string {
  if (isLangWatchDecisionModelId(value)) return modelNameOf({ modelId: value, isJudgeRouted });
  const entry = findDecisionModel(value);
  return entry && isOfferedDecisionModel(entry) ? `${entry.label} (needs a key)` : RETIRED_NAME;
}

/**
 * The row a saved model shows as. LangWatch's older id runs LangWatch Evals where the judge router
 * answers, so it keeps a row of its own there; anywhere else it is LangWatch Instant.
 */
export function shownDecisionModelOf({
  saved,
  isJudgeRouted,
}: {
  saved: string;
  isJudgeRouted: boolean;
}): string {
  if (isJudgeRouted || canonicalModelId(saved) !== HOSTED_DECISION_MODEL.value) return saved;
  return HOSTED_DECISION_MODEL.value;
}

/** The models to list: the project's own, and the saved one last when it is not among them. */
export function decisionModelsListedOf({
  models,
  saved,
  isJudgeRouted,
}: {
  models: readonly DecisionModelOption[];
  saved: string;
  isJudgeRouted: boolean;
}): readonly DecisionModelOption[] {
  const value = shownDecisionModelOf({ saved, isJudgeRouted });
  if (!value || models.some((model) => model.value === value)) return models;
  return [...models, { value, label: unofferedDecisionModelLabelOf({ value, isJudgeRouted }) }];
}
