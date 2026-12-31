/** What every judge call shares, with tools or without: its request, its limits and its price. */
import {
  getStaticModelCostRates,
  type JudgeMessage,
  type JudgeUsage,
  type ModelCostRate,
  ModelInputUnsupportedError,
  type ModelProviderJudgeStructuredInput,
  type SpendOnlineEvaluation,
} from "@langwatch/model-provider-contract";
import type { LanguageModelUsage } from "ai";
import type { z } from "zod";

import type { ExecutionDialect } from "./execution-handle.rules.ts";
import {
  judgeCostOf,
  type JudgePromptCache,
  judgeUsageOf,
  unreadableMediaKindsOf,
  unsendableAudioMediaTypesOf,
} from "./judge-structured.rules.ts";
import { hourCacheWritesOf, inputAudioTokensOf } from "./vercel-provider-usage.rules.ts";

/** The fields of a judge call that every way of asking it reads. */
type JudgeCallInput = Omit<ModelProviderJudgeStructuredInput<z.ZodType>, "schema">;

/** Refuses media the call cannot carry or the model cannot read, before the provider is asked. */
export function refuseUnsendableMedia({
  model,
  messages,
}: {
  model: string;
  messages: readonly JudgeMessage[];
}): void {
  const mediaTypes = unsendableAudioMediaTypesOf(messages);
  if (mediaTypes.length > 0) {
    throw new ModelInputUnsupportedError({ model, kinds: ["audio"], mediaTypes });
  }
  const kinds = unreadableMediaKindsOf({ model, messages });
  if (kinds.length > 0) throw new ModelInputUnsupportedError({ model, kinds });
}

/** The call's deadline, cut short when the caller's own signal aborts first. */
export function judgeAbortSignal({
  timeoutMs,
  signal,
}: Pick<JudgeCallInput, "timeoutMs" | "signal">): AbortSignal {
  const deadline = AbortSignal.timeout(timeoutMs);
  if (!signal) return deadline;
  const controller = new AbortController();
  const abort = (reason: unknown) => controller.abort(reason);
  if (signal.aborted) abort(signal.reason);
  signal.addEventListener("abort", () => abort(signal.reason), { once: true });
  deadline.addEventListener("abort", () => abort(deadline.reason), { once: true });
  return controller.signal;
}

/**
 * What the execution handle is asked: a cache marker prefers the Messages route (ADR-249). The
 * project's rules ride along, so the spend row is priced by the same lookup as the run (10986).
 */
export function executionRequestOf({
  input,
  projectRates,
}: {
  input: JudgeCallInput;
  projectRates: readonly ModelCostRate[] | undefined;
}): {
  projectId: string;
  featureKey: string;
  model?: string;
  preferMessagesDialect?: boolean;
  onlineEvaluation?: SpendOnlineEvaluation | undefined;
  projectRates?: readonly ModelCostRate[];
} {
  return {
    ...(projectRates?.length ? { projectRates } : {}),
    projectId: input.projectId,
    featureKey: input.featureKey,
    ...(input.model === undefined ? {} : { model: input.model }),
    ...(input.promptCache?.ttl ? { preferMessagesDialect: true } : {}),
    ...(input.onlineEvaluation ? { onlineEvaluation: input.onlineEvaluation } : {}),
  };
}

/** The call's prompt-cache request, when it asked for one. */
export function cacheOptionOf({
  input,
  dialect,
  model,
}: {
  input: JudgeCallInput;
  dialect: ExecutionDialect;
  model: string;
}): { cache?: JudgePromptCache } {
  const promptCache = input.promptCache;
  if (!promptCache) return {};
  const ttl = promptCache.ttl === undefined ? {} : { ttl: promptCache.ttl };
  return { cache: { dialect, model, key: promptCache.key, ...ttl } };
}

/** What the answered call used and cost, whether or not its verdict is valid. */
export function pricedCallOf({
  model,
  answered,
  projectRates,
}: {
  model: string;
  answered: {
    usage: LanguageModelUsage | undefined;
    /** The provider's own answer, which reports what the SDK's usage leaves out. */
    responseBody?: unknown;
    hourWrites: ReturnType<typeof hourCacheWritesOf>;
  };
  /** Absent when the project's rules could not be read, which leaves the call unpriced. */
  projectRates: readonly ModelCostRate[] | undefined;
}): { usage: JudgeUsage; costUsd: number | null } {
  const usage = judgeUsageOf(answered.usage);
  if (!projectRates) return { usage, costUsd: null };
  const cost = judgeCostOf({
    model,
    usage,
    inputAudioTokens: inputAudioTokensOf({
      responseBody: answered.responseBody,
      uncached: usage.inputTokens,
    }),
    cacheWrite1hTokens: answered.hourWrites,
    projectRates,
    catalogueRates: getStaticModelCostRates(),
  });
  return { usage, costUsd: cost.priced ? cost.usd : null };
}
