/**
 * An LLM judge run for a caller (the evaluate API, a guardrail, an SDK) rather than for a monitor:
 * which engine it names, what stays on langevals, and the result fields its callers parse.
 * @see modules/evaluation/specs/evaluate-api-llm-judge.feature
 */
import {
  type EvaluatorEngineReading,
  readEvaluatorEngine,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import { isDecisionModelId } from "@langwatch/model-provider-contract";

import type { JudgeTokensResult } from "./evaluation-judge-tokens.rules.ts";
import { toLangevalsContexts } from "./langevals-contexts.rules.ts";

const IMAGE_PATH = /\.(?:png|jpe?g|gif|webp|bmp|svg|tiff)$/i;
const MARKDOWN_IMAGE = /^!\[[^\]]*\]\((.+)\)$/s;

/** The engine a call runs, read from its evaluator type and settings as an online run reads it. */
export function callEngineReadingOf({
  evaluatorType,
  settings,
}: {
  evaluatorType: string;
  settings: Record<string, unknown> | undefined;
}): EvaluatorEngineReading {
  return readEvaluatorEngine({
    type: "evaluator",
    config: { evaluatorType, settings: settings ?? {} },
    isDecisionModel: isDecisionModelId,
  });
}

function isImageAddress(text: string): boolean {
  if (text.startsWith("data:image/")) return true;
  if (!/^https?:\/\//i.test(text) || !URL.canParse(text)) return false;
  return IMAGE_PATH.test(new URL(text).pathname);
}

/** A value that is one image and nothing else, the rule langevals' `detect_image` applies. */
function isWholeImage(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const text = value.trim();
  if (isImageAddress(text)) return true;
  const [, address] = MARKDOWN_IMAGE.exec(text) ?? [];
  return address !== undefined && isImageAddress(address.trim());
}

/** Whether langevals would send the judge an image: the judge in the app reads text only. */
export function sendsImage({ input, output, contexts }: Record<string, unknown>): boolean {
  return [input, output, ...(toLangevalsContexts(contexts) ?? [])].some(isWholeImage);
}

/** The fields the caller sent: a conversation it left out arrives as an empty list, not absent. */
export function sentFieldsOf(data: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(data).filter(
      ([name, value]) => value !== undefined && !(name === "conversation" && value === "[]"),
    ),
  );
}

/** The judge's result as langevals answers it: every verdict field present, and no token counts. */
export function callResultOf(judged: JudgeTokensResult): SingleEvaluationResult {
  if (judged.status !== "processed") return judged;
  const { score, passed, label, details, cost } = judged;
  return {
    status: "processed",
    score: score ?? null,
    passed: passed ?? null,
    label: label ?? null,
    details: details ?? null,
    cost: cost?.amount ? { currency: cost.currency, amount: cost.amount } : null,
  };
}
