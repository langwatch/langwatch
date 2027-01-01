/**
 * When an LLM judge's own settings say a run is skipped, not judged: content over its token limit,
 * or a field the question cannot be answered without.
 * @see modules/evaluator/specs/ragas-judges.feature
 */
import { promptVariablesOf } from "@langwatch/evaluator-contract";
import { estimateTokensFromBytes } from "@langwatch/trace-contract";

import { hasPromptValue, LIST_FIELDS } from "./judge-prompt-conditions.rules.ts";
import { toLangevalsContexts } from "./langevals-contexts.rules.ts";

/** The skips a judge's settings ask for; a judge that names none has its content cut to fit. */
export type LlmJudgeSkipSettings = {
  /** Skip content over the evaluator's max tokens, which then does not cut anything. */
  skipOverMaxTokens?: true | undefined;
  /** The fields a run is skipped without: of each group, one with a value is enough. */
  skipWhenMissing?: string[][] | undefined;
  /** Send only the fields the prompt names; the others a run carries are left out. */
  namedFieldsOnly?: true | undefined;
};

export type LlmJudgeSettingsSkip =
  | Readonly<{ kind: "judged" }>
  | Readonly<{
      kind: "skip";
      details: string;
      reason: "evaluator_input_too_large" | "evaluator_missing_field";
    }>;

export function llmJudgeSkipSettingsOf(
  settings: Record<string, unknown> | undefined,
): LlmJudgeSkipSettings {
  const missing: unknown[] = Array.isArray(settings?.skip_when_missing)
    ? settings.skip_when_missing
    : [];
  const groups = missing
    .map((entry) => (Array.isArray(entry) ? entry : [entry]))
    .map((names: unknown[]) =>
      names.filter((name): name is string => typeof name === "string" && name !== ""),
    )
    .filter((names) => names.length > 0);
  return {
    ...(settings?.over_max_tokens === "skip" ? { skipOverMaxTokens: true as const } : {}),
    ...(groups.length > 0 ? { skipWhenMissing: groups } : {}),
    ...(settings?.named_fields_only === true ? { namedFieldsOnly: true as const } : {}),
  };
}

/** A field's texts: each entry of a list field, or the one value. */
function textsOf({ name, data }: { name: string; data: Record<string, unknown> }): string[] {
  const value = Object.hasOwn(data, name) ? data[name] : undefined;
  if (value === undefined || value === null) return [];
  if (LIST_FIELDS.has(name)) return toLangevalsContexts(value) ?? [];
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.trim() ? [text] : [];
}

/** The groups of fields this run has no value for. */
export function missingFieldsOf({
  groups,
  data,
  isNullText,
}: {
  groups: readonly string[][];
  data: Record<string, unknown>;
  isNullText?: boolean | undefined;
}): string[][] {
  return groups.filter(
    (names) => !names.some((name) => hasPromptValue({ name, data, isNullText })),
  );
}

/** What a run sends its judge: every field, or only those the prompt names. */
export function llmJudgeSentDataOf({
  settings: { namedFieldsOnly },
  prompt,
  data,
}: {
  settings: LlmJudgeSkipSettings;
  prompt: string;
  data: Record<string, unknown>;
}): Record<string, unknown> {
  if (!namedFieldsOnly) return data;
  const named = new Set(promptVariablesOf(prompt));
  return Object.fromEntries(Object.entries(data).filter(([name]) => named.has(name)));
}

/** Whether a judge is sent its content whole or not at all, so a run that does not fit skips. */
export function isLlmJudgeReadWhole({
  skipOverMaxTokens,
  scoreFromList,
}: Pick<LlmJudgeSkipSettings, "skipOverMaxTokens"> &
  Readonly<{ scoreFromList?: string | undefined }>): boolean {
  // An average precision needs every context at its own rank, so none may be left out.
  return skipOverMaxTokens === true || scoreFromList === "average_precision";
}

/** The skip of a judge that reads its content whole, when this run's does not fit the model. */
export function llmJudgeWholeSkipOf({
  isReadWhole,
  budget,
  isCut,
}: {
  isReadWhole: boolean;
  budget: number;
  isCut: boolean;
}): LlmJudgeSettingsSkip {
  if (!isCut || !isReadWhole) return { kind: "judged" };
  return {
    kind: "skip",
    details: `The content is larger than the maximum of ${budget} tokens the model can be sent`,
    reason: "evaluator_input_too_large",
  };
}

/** The content a judge is sent as sections of its own when its prompt does not name it. */
const UNNAMED_CONTENT = ["input", "output", "contexts"];

export function llmJudgeSettingsSkipOf({
  settings: { skipOverMaxTokens, skipWhenMissing = [], maxTokens },
  prompt,
  data,
  sent,
  stableVariables,
}: {
  settings: LlmJudgeSkipSettings & Readonly<{ maxTokens: number | undefined }>;
  prompt: string;
  data: Record<string, unknown>;
  /** Those of the fields the judge may be sent. */
  sent: Record<string, unknown>;
  /** The variables sent in the stable context, whether or not the prompt names them. */
  stableVariables: readonly string[];
}): LlmJudgeSettingsSkip {
  const missing = missingFieldsOf({ groups: skipWhenMissing, data });
  if (missing.length > 0) {
    return {
      kind: "skip",
      details: `Nothing to judge: the run has no ${missing.map((names) => names.join(" or ")).join(", no ")}`,
      reason: "evaluator_missing_field",
    };
  }
  if (!skipOverMaxTokens || maxTokens === undefined) return { kind: "judged" };
  const names = new Set([...promptVariablesOf(prompt), ...UNNAMED_CONTENT, ...stableVariables]);
  const tokens = [...names]
    .flatMap((name) => textsOf({ name, data: sent }))
    .reduce((sum, text) => sum + estimateTokensFromBytes(text), 0);
  if (tokens <= maxTokens) return { kind: "judged" };
  return {
    kind: "skip",
    details: `Total tokens exceed the maximum of ${maxTokens}: ${tokens}`,
    reason: "evaluator_input_too_large",
  };
}
