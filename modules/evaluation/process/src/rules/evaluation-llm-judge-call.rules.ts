/**
 * An LLM judge run for a caller (the evaluate API, a guardrail, an SDK) rather than for a monitor:
 * which engine it names, the fields it sent, and the result fields its callers parse.
 * @see modules/evaluation/specs/evaluate-api-llm-judge.feature
 */
import {
  type EvaluatorEngine,
  type EvaluatorEngineReading,
  isJudgeEngine,
  judgeEngineOnSettings,
  readEvaluatorEngine,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { OnlineEvaluationSpendReference } from "@langwatch/gateway-contract";
import {
  isDecisionModelId,
  type JudgeMessage,
  type JudgePromptCacheTtl,
  type ModelProviderJudgeStructuredInput,
} from "@langwatch/model-provider-contract";
import type { z } from "zod";

import type { JudgeTokensResult } from "./evaluation-judge-tokens.rules.ts";
import type {
  LlmJudgeRequest,
  LlmJudgeSettings,
  LlmJudgeVerdict,
} from "./evaluation-llm-judge.rules.ts";

/** The feature the judge call names in the spend ledger; the evaluator's own model runs. */
const LLM_JUDGE_FEATURE_KEY = "evaluator.create_default";
/** One judge call's ceiling, the provider's own retries included. */
const LLM_JUDGE_TIMEOUT_MS = 120_000;

/** The model call of a request: its limits, its cache marker and whose spend it is. */
export function llmJudgeModelCallOf({
  projectId,
  monitorId,
  settings,
  request,
  examples,
  ttl,
  queued,
  onlineEvaluation,
  signal,
}: Readonly<{
  projectId: string;
  monitorId: string | undefined;
  settings: LlmJudgeSettings;
  request: Extract<LlmJudgeRequest, { kind: "ask" }>;
  examples: readonly JudgeMessage[];
  ttl: JudgePromptCacheTtl | undefined;
  /** A queued run makes one attempt; its queue retries. */
  queued: boolean;
  onlineEvaluation: OnlineEvaluationSpendReference | undefined;
  signal: AbortSignal | undefined;
}>): ModelProviderJudgeStructuredInput<z.ZodType<LlmJudgeVerdict>> {
  const { model, temperature, reasoningEffort } = settings;
  return {
    projectId,
    featureKey: LLM_JUDGE_FEATURE_KEY,
    ...(model === undefined ? {} : { model }),
    system: request.system,
    messages: [...examples, ...request.messages],
    schema: request.schema,
    timeoutMs: LLM_JUDGE_TIMEOUT_MS,
    deterministic: true,
    ...(temperature === undefined ? {} : { temperature }),
    ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
    promptCache: { key: `${projectId}:${monitorId ?? "draft"}`, ...(ttl ? { ttl } : {}) },
    ...(signal ? { signal } : {}),
    ...(queued ? { maxRetries: 0 } : {}),
    ...(onlineEvaluation ? { onlineEvaluation } : {}),
  };
}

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

/**
 * The engine a run judges with: the judge its monitor saved, on the model its settings name, or
 * the one its type and settings name when the monitor saved none.
 */
export function runEngineReadingOf({
  engine,
  ...run
}: {
  engine: EvaluatorEngine | null | undefined;
  evaluatorType: string;
  settings: Record<string, unknown> | undefined;
}): EvaluatorEngineReading {
  if (engine?.kind === "agent") return { kind: "engine", engine };
  if (!engine || !isJudgeEngine(engine)) return callEngineReadingOf(run);
  const { settings } = run;
  return {
    kind: "engine",
    engine: judgeEngineOnSettings({ engine, settings, isDecisionModel: isDecisionModelId }),
  };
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
