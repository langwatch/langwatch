/**
 * What one run asks once its judge's prompt conditions are settled: the sides the run takes, and
 * the content without the fields that only a side left out names.
 * @see modules/evaluation/specs/judge-prompt-conditions.feature
 */
import type { JudgeTraceMedia } from "./evaluation-judge-media-scan.rules.ts";
import { missingFieldsOf } from "./evaluation-llm-judge-skip.rules.ts";
import {
  type LlmJudgeSettings,
  llmJudgeTemplateOf,
  namedContentOf,
} from "./evaluation-llm-judge.rules.ts";
import { settledJudgePromptOf } from "./judge-prompt-conditions.rules.ts";

/** The run's data without a content field the saved text names and the settled one does not. */
export function settledContentOf({
  saved,
  settled,
  data,
}: {
  saved: string;
  settled: string;
  data: Record<string, unknown>;
}): Record<string, unknown> {
  const kept = namedContentOf(settled);
  const leftOut: readonly string[] = [...namedContentOf(saved)].filter((name) => !kept.has(name));
  if (leftOut.length === 0) return data;
  return Object.fromEntries(Object.entries(data).filter(([name]) => !leftOut.includes(name)));
}

/**
 * What one run asks once its prompt's conditions are settled: the judge's text with the sides this
 * run takes, and the data without a content field that only a side left out names.
 */
export function settledJudgeRunOf({
  settings,
  data,
  traceMedia,
}: {
  settings: LlmJudgeSettings;
  data: Record<string, unknown>;
  traceMedia?: JudgeTraceMedia | undefined;
}): { settings: LlmJudgeSettings; data: Record<string, unknown> } {
  const settle = (prompt: string) => settledJudgePromptOf({ prompt, data, traceMedia });
  const messages = settings.messages
    ?.map((message) => ({ ...message, content: settle(message.content) }))
    .filter((message) => message.content.trim() !== "");
  const { skipWhenMissing } = settings;
  const settled: LlmJudgeSettings = {
    ...settings,
    prompt: settle(settings.prompt),
    // Read on the whole run: a field only the unused side names is there, though it is not sent.
    ...(skipWhenMissing
      ? { skipWhenMissing: missingFieldsOf({ groups: skipWhenMissing, data }) }
      : {}),
    ...(messages ? { messages } : {}),
  };
  return {
    settings: settled,
    data: settledContentOf({
      saved: llmJudgeTemplateOf(settings),
      settled: llmJudgeTemplateOf(settled),
      data,
    }),
  };
}
