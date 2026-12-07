/**
 * What the Default models pickers list and in what order, as pure functions.
 * Contract: specs/model-providers/instant-evals-decision-model.feature (ADR-182),
 *           specs/model-providers/judge-default-model.feature.
 */

import {
  DECISION_MODELS,
  decisionModelPickerTitle,
  findDecisionModel,
  LANGWATCH_DECISION_PREVIEWS,
  ownDecisionModelPickerOptions,
  type BuiltInModel,
  type LangWatchDecisionPreview,
  type ModelPickerOption,
  type ModelRole,
} from "@langwatch/model-provider-contract";

/** Every decision model's picker title keyed by its id, for a chip or row beside its icon. */
export const DECISION_MODEL_DISPLAY_NAMES: Readonly<Record<string, string>> = Object.fromEntries(
  DECISION_MODELS.map((entry) => [entry.id, decisionModelPickerTitle(entry)]),
);

/** Offers that leave LangWatch's own model one switch away: the organization's, or its admin's. */
const HOSTED_ONE_SWITCH_AWAY: ReadonlySet<string> = new Set(["enable", "ask_admin"]);

/**
 * Whether the column may offer LangWatch Instant (preview): released, or one switch away. Not
 * answered yet counts as offered, so a released organization never sees it flicker to "Not set".
 */
export function isHostedDecisionModelOffered(
  access: { hostedReleased: boolean; offer: string } | undefined,
): boolean {
  if (!access) return true;
  return access.hostedReleased || HOSTED_ONE_SWITCH_AWAY.has(access.offer);
}

/** Whether the column can show a stored id; an id the catalogue dropped reads as unset. */
export function isShownDecisionModel(id: string | null | undefined): id is string {
  return !!id && !!findDecisionModel(id);
}

/** The tag on a LangWatch decision model that has no model behind it yet. */
const COMING_SOON_HINT = "Coming soon";

/**
 * LangWatch's decision models in the Instant Evals picker: pickable where they fill the column,
 * else coming soon, shown only with the judge router flag (ADR-190). Never LangWatch Evals
 * (preview): only an LLM judge picks it, and nothing the column feeds is routed.
 */
function langwatchDecisionOptions({
  isJudgeRouted,
}: {
  isJudgeRouted: boolean;
}): ModelPickerOption[] {
  const fillsColumn = (preview: LangWatchDecisionPreview) =>
    preview.fills.includes("INSTANT_EVALS");
  const shown = LANGWATCH_DECISION_PREVIEWS.filter(
    (preview) => !preview.isJudgeRouter && (isJudgeRouted || fillsColumn(preview)),
  );
  return shown.map((preview) => {
    const option = { label: preview.label, value: preview.id, subtitle: preview.description };
    if (fillsColumn(preview)) return option;
    return { ...option, disabled: true, hint: COMING_SOON_HINT };
  });
}

/**
 * The decision model picker: LangWatch's models (when offered) first, then the own-key catalogue.
 * Only what the server says would run can be picked; the rest say which key to add. `pickable`
 * undefined means not loaded (or no scope picked), so no own models yet.
 */
export function decisionModelPickerOptions({
  pickable,
  isJudgeRouted,
  isHostedOffered = true,
}: {
  pickable: readonly BuiltInModel[] | undefined;
  isJudgeRouted: boolean;
  isHostedOffered?: boolean;
}): ModelPickerOption[] {
  return [
    ...(isHostedOffered ? langwatchDecisionOptions({ isJudgeRouted }) : []),
    ...(pickable === undefined ? [] : ownDecisionModelPickerOptions(pickable)),
  ];
}

/**
 * One column's picker. Instant Evals lists decision models only; every other column, Judge
 * included, lists the LLMs (ADR-182).
 */
export function rolePickerOptions({
  role,
  decisionOptions,
  llmOptions,
}: {
  role: ModelRole;
  decisionOptions: ModelPickerOption[];
  llmOptions: ModelPickerOption[];
}): ModelPickerOption[] {
  return role === "INSTANT_EVALS" ? decisionOptions : llmOptions;
}
