import {
  isLlmJudgeEvaluator,
  PII_DETECTION_EVALUATOR,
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
 * Settings parsed by the evaluator's own schema, with the generation parameters and an LLM
 * judge's messages the parse would drop put back. Throws the schema's error when invalid.
 * @see modules/evaluation/specs/evaluate-api-llm-judge.feature
 */
export function parseDispatchSettings({
  checkType,
  schema,
  settings,
}: {
  checkType: string;
  schema: z.ZodType<Record<string, unknown>> | undefined;
  settings: Record<string, unknown>;
}): Record<string, unknown> | undefined {
  if (!schema) return undefined;
  return {
    ...pickGenerationParams(settings),
    ...pickJudgeMessages({ checkType, settings }),
    ...schema.parse(settings),
  };
}

/**
 * The saved settings under a call's own. A call's prompt alone drops the saved messages, which
 * a judge reads first; its messages alone become the prompt too, joined as the editor saves it,
 * so a judge that reads only the prompt reads the same text.
 */
export function callSettingsOver({
  saved,
  call,
}: {
  saved: Record<string, unknown>;
  call: Record<string, unknown> | undefined;
}): Record<string, unknown> {
  const { messages: _savedMessages, ...savedWithoutMessages } = saved;
  const promptAlone = call?.prompt !== undefined && call.messages === undefined;
  const sent = call?.prompt === undefined ? findLlmJudgeMessages(call?.messages) : [];
  const joined = sent.length > 0 ? { prompt: sent.map(({ content }) => content).join("\n\n") } : {};
  return { ...(promptAlone ? savedWithoutMessages : saved), ...joined, ...call };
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
