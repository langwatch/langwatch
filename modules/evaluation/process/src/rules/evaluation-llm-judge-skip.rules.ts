/**
 * When an LLM judge's own settings say a run is skipped, not judged: content over its token limit,
 * or a field the question cannot be answered without.
 * @see modules/evaluator/specs/ragas-judges.feature
 */
import { promptVariablesOf } from "@langwatch/evaluator-contract";
import { estimateTokensFromBytes } from "@langwatch/trace-contract";

/** The skips a judge's settings ask for; a judge that names none has its content cut to fit. */
export type LlmJudgeSkipSettings = {
  /** Skip content over the evaluator's max tokens, which then does not cut anything. */
  skipOverMaxTokens?: true | undefined;
  /** The fields a run is skipped without. */
  skipWhenMissing?: string[] | undefined;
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
  };
}

/** A field's texts: each entry of a list, or the one value. */
function textsOf(value: unknown): string[] {
  const values: unknown[] = Array.isArray(value) ? value : [value];
  return values.flatMap((each) => {
    if (each === undefined || each === null) return [];
    const text = typeof each === "string" ? each : JSON.stringify(each);
    return text.trim() ? [text] : [];
  });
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
  const missing = skipWhenMissing.filter((name) => textsOf(data[name]).length === 0);
  if (missing.length > 0) {
    return {
      kind: "skip",
      details: `Nothing to compare with: ${missing.join(", ")} is empty`,
      reason: "evaluator_missing_field",
    };
  }
  if (!skipOverMaxTokens || maxTokens === undefined) return { kind: "judged" };
  const tokens = promptVariablesOf(prompt)
    .flatMap((name) => textsOf(data[name]))
    .reduce((sum, text) => sum + estimateTokensFromBytes(text), 0);
  if (tokens <= maxTokens) return { kind: "judged" };
  return {
    kind: "skip",
    details: `Total tokens exceed the maximum of ${maxTokens}: ${tokens}`,
    reason: "evaluator_input_too_large",
  };
}
