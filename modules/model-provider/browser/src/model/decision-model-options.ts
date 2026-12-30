/**
 * What the Default models pickers list and in what order, as pure functions.
 * Contract: specs/model-providers/instant-evals-decision-model.feature (ADR-182),
 *           specs/model-providers/judge-default-model.feature.
 */

import {
  DECISION_MODELS,
  decisionModelPickerTitle,
  findDecisionModel,
  canonicalModelId,
  LANGWATCH_DECISION_PREVIEWS,
  LANGWATCH_JUDGE_MODEL_ID,
  langwatchJudgePickerOption,
  ownDecisionModelPickerOptions,
  type BuiltInModel,
  type LangWatchDecisionPreview,
  type ModelPickerOption,
  type ModelRole,
} from "@langwatch/model-provider-contract";

/** Every decision model's picker title keyed by its id, for a chip or row beside its icon. */
export const DECISION_MODEL_DISPLAY_NAMES: Readonly<Record<string, string>> = Object.fromEntries([
  ...DECISION_MODELS.map((entry): [string, string] => [entry.id, decisionModelPickerTitle(entry)]),
  // Judge (preview) is no decision model, but a Judge cell or chip names it all the same.
  [LANGWATCH_JUDGE_MODEL_ID, langwatchJudgePickerOption().label],
]);

/**
 * Whether the id names a model LangWatch hosts (Instant, Evals, Judge, under any of their ids). It
 * runs on LangWatch's own access, not a provider key of the organization's, so no provider-key
 * check can find it missing.
 */
export function isLangWatchHostedModelId(id: string): boolean {
  const canonical = canonicalModelId(id);
  return LANGWATCH_DECISION_PREVIEWS.some((preview) => preview.id === canonical);
}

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

/** Why a self-hosted install is not offered LangWatch Instant (preview), as the server names it. */
type SelfHostedOffer = "not_in_license" | "switched_off" | "not_connected" | "ask_operator";

/**
 * Why LangWatch Instant (preview) is not listed on a self-hosted install, and who can turn it on,
 * keyed by the server's offer. `not_connected` also covers a deployment that does not permit
 * Connect, so it names whoever runs the install, not a Settings toggle.
 */
const HOSTED_UNAVAILABLE_NOTE: Readonly<Record<SelfHostedOffer, string>> = {
  not_in_license:
    "LangWatch Instant (preview) comes with a LangWatch Enterprise licence that includes it. An admin can check the licence in Settings, License.",
  switched_off:
    "LangWatch Instant (preview) is switched off for your organization. An admin can switch it back on in Settings, Connect.",
  not_connected:
    "LangWatch Instant (preview) needs this install connected to LangWatch. Whoever runs the install turns Connect on and keeps LangWatch reachable.",
  ask_operator:
    "LangWatch Instant (preview) is off on this install. Ask whoever runs it to switch Instant Evals on.",
};

function isSelfHostedOffer(offer: string): offer is SelfHostedOffer {
  return Object.hasOwn(HOSTED_UNAVAILABLE_NOTE, offer);
}

/** Why the column leaves out LangWatch Instant (preview), or null when there is none to give. */
export function hostedDecisionModelUnavailableNote(
  access: { hostedReleased: boolean; offer: string } | undefined,
): string | null {
  if (!access || access.hostedReleased || !isSelfHostedOffer(access.offer)) return null;
  return HOSTED_UNAVAILABLE_NOTE[access.offer];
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

/** The own-key catalogue in order, while own models are on and the server has answered. */
function ownDecisionOptions({
  pickable,
  isOwnModelEnabled,
}: {
  pickable: readonly BuiltInModel[] | undefined;
  isOwnModelEnabled: boolean;
}): ModelPickerOption[] {
  if (!isOwnModelEnabled || pickable === undefined) return [];
  return ownDecisionModelPickerOptions(pickable);
}

/**
 * The decision model picker: LangWatch's models (when offered) first, then the own-key catalogue.
 * Only what the server says would run can be picked; with own models on, the rest say which key
 * to add. `pickable` undefined means not loaded (or no scope picked), so no own models yet.
 */
export function decisionModelPickerOptions({
  pickable,
  isJudgeRouted,
  isOwnModelEnabled,
  isHostedOffered = true,
}: {
  pickable: readonly BuiltInModel[] | undefined;
  isJudgeRouted: boolean;
  isOwnModelEnabled: boolean;
  isHostedOffered?: boolean;
}): ModelPickerOption[] {
  return [
    ...(isHostedOffered ? langwatchDecisionOptions({ isJudgeRouted }) : []),
    ...ownDecisionOptions({ pickable, isOwnModelEnabled }),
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
