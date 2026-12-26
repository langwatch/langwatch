/**
 * When an LLM judge's own settings say a run is skipped, not judged: content over its token limit,
 * or a field the question cannot be answered without.
 * @see modules/evaluator/specs/ragas-judges.feature
 */
import { promptVariablesOf } from "@langwatch/evaluator-contract";
import { estimateTokensFromBytes } from "@langwatch/trace-contract";

import { toLangevalsContexts } from "./langevals-contexts.rules.ts";

/** The skips a judge's settings ask for; a judge that names none has its content cut to fit. */
export type LlmJudgeSkipSettings = {
  /** Skip content over the evaluator's max tokens, which then does not cut anything. */
  skipOverMaxTokens?: true | undefined;
  /** The fields a run is skipped without. */
  skipWhenMissing?: string[] | undefined;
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
  const names = missing.filter((name): name is string => typeof name === "string" && name !== "");
  return {
    ...(settings?.over_max_tokens === "skip" ? { skipOverMaxTokens: true as const } : {}),
    ...(names.length > 0 ? { skipWhenMissing: names } : {}),
    ...(settings?.named_fields_only === true ? { namedFieldsOnly: true as const } : {}),
  };
}

/** The fields that hold a list of texts, which may arrive as its JSON. */
const LIST_FIELDS: ReadonlySet<string> = new Set(["contexts", "expected_contexts"]);

/** A field's texts: each entry of a list field, or the one value. */
function textsOf({ name, data }: { name: string; data: Record<string, unknown> }): string[] {
  const value = Object.hasOwn(data, name) ? data[name] : undefined;
  if (value === undefined || value === null) return [];
  if (LIST_FIELDS.has(name)) return toLangevalsContexts(value) ?? [];
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.trim() ? [text] : [];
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

export function llmJudgeSettingsSkipOf({
  settings: { skipOverMaxTokens, skipWhenMissing = [], maxTokens },
  prompt,
  data,
}: {
  settings: LlmJudgeSkipSettings & Readonly<{ maxTokens: number | undefined }>;
  prompt: string;
  data: Record<string, unknown>;
}): LlmJudgeSettingsSkip {
  const missing = skipWhenMissing.filter((name) => textsOf({ name, data }).length === 0);
  if (missing.length > 0) {
    return {
      kind: "skip",
      details: `Nothing to judge: ${missing.join(", ")} is empty`,
      reason: "evaluator_missing_field",
    };
  }
  if (!skipOverMaxTokens || maxTokens === undefined) return { kind: "judged" };
  const tokens = promptVariablesOf(prompt)
    .flatMap((name) => textsOf({ name, data }))
    .reduce((sum, text) => sum + estimateTokensFromBytes(text), 0);
  if (tokens <= maxTokens) return { kind: "judged" };
  return {
    kind: "skip",
    details: `Total tokens exceed the maximum of ${maxTokens}: ${tokens}`,
    reason: "evaluator_input_too_large",
  };
}
