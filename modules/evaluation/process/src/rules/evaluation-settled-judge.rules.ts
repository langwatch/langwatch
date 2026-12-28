/**
 * A run whose judge's prompt conditions are settled. Each judge settles on the values it reads
 * itself, so nothing before it drops a section.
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

/** The settings and the data langevals is sent, which fills a prompt from those fields alone. */
export function settledCallOf({
  settings,
  data,
}: {
  settings: Record<string, unknown>;
  data: Record<string, unknown>;
}): { settings: Record<string, unknown>; data: Record<string, unknown> } {
  const { prompt: saved } = settings;
  if (typeof saved !== "string") return { settings, data };
  const prompt = settledJudgePromptOf({ prompt: saved, data });
  return {
    settings: { ...settings, prompt },
    data: settledContentOf({ saved, settled: prompt, data }),
  };
}
