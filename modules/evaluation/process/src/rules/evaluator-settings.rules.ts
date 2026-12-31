import {
  isLlmJudgeEvaluator,
  isRetiredEvaluatorType,
  PII_DETECTION_EVALUATOR,
  pickJudgeOptions,
  piiEntitySwitchesOf,
} from "@langwatch/evaluator-contract";
import type { z } from "zod";

import { findLlmJudgeMessages } from "./evaluation-llm-judge.rules.ts";
import { instantEvalJudgeOf } from "./instant-eval-judge-dispatch.rules.ts";

/** The generation parameters an evaluator's judge model may carry: main's whitelist. */
const GENERATION_PARAM_KEYS = [
  "temperature",
  "max_tokens",
  "top_p",
  "frequency_penalty",
  "presence_penalty",
  "seed",
  "reasoning_effort",
] as const;

/** The whitelisted generation parameters in these settings; absent and null ones stay absent. */
export function pickGenerationParams(
  settings: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  if (!settings) return {};
  return Object.fromEntries(
    GENERATION_PARAM_KEYS.flatMap((key) =>
      settings[key] === undefined || settings[key] === null ? [] : [[key, settings[key]]],
    ),
  );
}

/**
 * An LLM judge's messages, each its role and text alone, as an online run reads them. A judge
 * on a decision model reads its prompt alone, so none are kept for it.
 */
function pickJudgeMessages({
  checkType,
  settings,
}: {
  checkType: string;
  settings: Record<string, unknown>;
}): { messages?: ReturnType<typeof findLlmJudgeMessages> } {
  if (!isLlmJudgeEvaluator(checkType)) return {};
  if (instantEvalJudgeOf({ evaluatorType: checkType, settings }).kind === "instant_eval") return {};
  const messages = findLlmJudgeMessages(settings.messages);
  return messages.length > 0 ? { messages } : {};
}

/**
 * A retired check's settings with the model it was given, or none: its old schema fills in a
 * default nobody saved, or drops a model it never declared, and its judge asks the saved one first.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
export function withGivenModelOnly({
  checkType,
  given,
  settings,
}: {
  checkType: string;
  given: Record<string, unknown>;
  settings: Record<string, unknown>;
}): Record<string, unknown> {
  if (!isRetiredEvaluatorType(checkType)) return settings;
  const { model: _default, ...rest } = settings;
  return typeof given.model === "string" && given.model ? { ...rest, model: given.model } : rest;
}

/**
 * Settings parsed by the evaluator's own schema, with the generation parameters, the judge
 * options and an LLM judge's messages the parse would drop put back. Throws when invalid.
 * @see modules/evaluation/specs/evaluate-api-llm-judge.feature
 */
export function parseDispatchSettings({
  checkType,
  schema,
  settings,
  given = settings,
}: {
  checkType: string;
  /** The settings as they were saved and sent, without the evaluator's defaults. */
  given?: Record<string, unknown>;
  schema: z.ZodType<Record<string, unknown>> | undefined;
  settings: Record<string, unknown>;
}): Record<string, unknown> | undefined {
  if (!schema) return undefined;
  const parsed = {
    ...pickGenerationParams(settings),
    ...pickJudgeOptions(settings),
    ...pickJudgeMessages({ checkType, settings }),
    ...schema.parse(settings),
  };
  return withGivenModelOnly({ checkType, given, settings: parsed });
}

/** The text of a judge's messages joined, as the editor saves its prompt; none without text. */
function joinedPromptOf(messages: unknown): { prompt?: string } {
  const withText = findLlmJudgeMessages(messages);
  return withText.length > 0 ? { prompt: withText.map(({ content }) => content).join("\n\n") } : {};
}

/**
 * The saved settings under a call's own. For an LLM judge, a call's prompt alone drops the saved
 * messages, which the judge reads first; otherwise the prompt is the messages that win joined,
 * as the editor saves it, so a judge that reads only the prompt reads the same text.
 */
export function callSettingsOver({
  checkType,
  saved,
  call,
}: {
  checkType: string;
  saved: Record<string, unknown>;
  call: Record<string, unknown> | undefined;
}): Record<string, unknown> {
  if (!isLlmJudgeEvaluator(checkType)) return { ...saved, ...call };
  const { messages: _savedMessages, ...savedWithoutMessages } = saved;
  if (call?.prompt !== undefined && call.messages === undefined) {
    return { ...savedWithoutMessages, ...call };
  }
  const merged = { ...saved, ...call };
  return call?.prompt === undefined ? { ...merged, ...joinedPromptOf(merged.messages) } : merged;
}

/**
 * A PII check's saved entity switches read through `piiEntitySwitchesOf` before the schema
 * parse fills its defaults, so a check saved before the CPF switch keeps Aadhaar on.
 * @see modules/evaluation/specs/pii-evaluator-on-model.feature
 */
export function withSavedPiiSwitchesRead({
  checkType,
  settings,
}: {
  checkType: string;
  settings: Record<string, unknown>;
}): Record<string, unknown> {
  if (checkType !== PII_DETECTION_EVALUATOR || settings.entities === undefined) return settings;
  return { ...settings, entities: piiEntitySwitchesOf(settings.entities) };
}
