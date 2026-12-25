/**
 * One LLM tool call on a route table backend: its worst case held first, the rate permit, the
 * call and its cost added to the caller's spend. The scenario turn decision and the completion
 * both send through it (ADR-004 decision 6).
 */

import {
  isInstantEvalJudgeLlmKind,
  type InstantEvalClassification,
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeRouteTable,
  type InstantEvalScenarioJudgeTool,
} from "@langwatch/instant-eval-judge-contract";
import type { Logger } from "@langwatch/observability";

import type { InstantEvalRateLimiter } from "../channels/instant-eval-classifier.channel.ts";
import type {
  InstantEvalLlmJudgeChannel,
  InstantEvalLlmToolCallAnswer,
} from "../channels/instant-eval-llm-judge.channel.ts";
import {
  instantEvalJudgeLateSpendOf,
  instantEvalJudgeLlmCallWorstCaseNanoUsd,
  instantEvalJudgeSpendAfterCall,
} from "../rules/instant-eval-judge-route-cost.rules.ts";
import { instantEvalJudgeLlmCallPermitOf } from "../rules/instant-eval-judge-route.rules.ts";
import type { InstantEvalJudgeCallHoldService } from "./instant-eval-judge-call-hold.service.ts";

/** What a judgement's sends billed so far, added to by each send. */
export type InstantEvalJudgeSendSpend = {
  inputTokens: number;
  outputTokens: number;
  costNanoUsd: number;
};

export type InstantEvalJudgeForcedToolSent =
  | Readonly<{ isSent: false }>
  | Readonly<{ isSent: true; answer: InstantEvalLlmToolCallAnswer | undefined }>;

type InstantEvalJudgeForcedToolSendDeps = Readonly<{
  table: InstantEvalJudgeRouteTable;
  pricing: InstantEvalJudgeRoutePricing;
  llmJudge: InstantEvalLlmJudgeChannel;
  limiter: InstantEvalRateLimiter;
  logger: Pick<Logger, "error">;
}>;

export class InstantEvalJudgeForcedToolSendService {
  private constructor(private readonly deps: InstantEvalJudgeForcedToolSendDeps) {}

  static create(deps: InstantEvalJudgeForcedToolSendDeps): InstantEvalJudgeForcedToolSendService {
    return new InstantEvalJudgeForcedToolSendService(deps);
  }

  /**
   * One send to `backend`, billed into `spend`; not sent when the hold cannot take its worst case.
   * A backend that is not an LLM, or a failed send, answers nothing; a stop rethrows.
   */
  async send({
    backend,
    projectId,
    system,
    user,
    tools,
    forcedTool,
    spend,
    hold,
    signal,
    onLateSpend,
  }: {
    backend: string;
    projectId: string;
    system: string;
    user: string;
    tools: readonly InstantEvalScenarioJudgeTool[];
    forcedTool?: string;
    spend: InstantEvalJudgeSendSpend;
    hold: InstantEvalJudgeCallHoldService | undefined;
    signal?: AbortSignal | undefined;
    onLateSpend: NonNullable<InstantEvalClassification["onLateSpend"]>;
  }): Promise<InstantEvalJudgeForcedToolSent> {
    const { table, pricing } = this.deps;
    const config = table.backends[backend];
    if (!config?.model || tools.length === 0) return { isSent: true, answer: undefined };
    if (!isInstantEvalJudgeLlmKind(config.kind)) return { isSent: true, answer: undefined };
    const heldNanoUsd = hold
      ? instantEvalJudgeLlmCallWorstCaseNanoUsd({ backend, table, pricing, system, user, tools })
      : 0;
    if (hold && !(await hold.hold(heldNanoUsd))) return { isSent: false };
    const costBefore = spend.costNanoUsd;
    let isUsageUnread = false;
    try {
      await this.deps.limiter.acquire(
        instantEvalJudgeLlmCallPermitOf({ projectId, system, user }),
        signal,
      );
      const answer = await this.deps.llmJudge.call(
        {
          wire: config.kind,
          model: config.model,
          timeoutMs: config.timeoutMs,
          ...(config.reasoningEffort ? { reasoningEffort: config.reasoningEffort } : {}),
          ...(config.maxOutputTokens === undefined
            ? {}
            : { maxOutputTokens: config.maxOutputTokens }),
          system,
          user,
          tools,
          ...(forcedTool ? { forcedTool } : {}),
          onLateUsage: (usage) =>
            onLateSpend(instantEvalJudgeLateSpendOf({ backend, ...usage, pricing })),
        },
        ...(signal ? [signal] : []),
      );
      this.pay({ backend, spend, ...answer });
      isUsageUnread = answer.outcome === "skipped" && answer.isUsageUnread === true;
      return { isSent: true, answer };
    } catch (error) {
      if (signal?.aborted) throw error;
      this.deps.logger.error({ error, backend }, "Instant Evals judge LLM tool call threw");
      return { isSent: true, answer: undefined };
    } finally {
      const costNanoUsd = isUsageUnread ? heldNanoUsd : spend.costNanoUsd - costBefore;
      hold?.settle({ heldNanoUsd, costNanoUsd });
    }
  }

  private pay({
    backend,
    spend,
    inputTokens,
    outputTokens,
  }: {
    backend: string;
    spend: InstantEvalJudgeSendSpend;
    inputTokens: number;
    outputTokens: number;
  }): void {
    const after = instantEvalJudgeSpendAfterCall({
      spend,
      backend,
      inputTokens,
      outputTokens,
      pricing: this.deps.pricing,
    });
    Object.assign(spend, after.spend);
    if (!after.isUnpriced) return;
    // Boot refuses a table whose LLM backends have no price: a bug, not a deploy slip.
    this.deps.logger.error({ backend }, "Instant Evals judge called a backend with no price");
  }
}
