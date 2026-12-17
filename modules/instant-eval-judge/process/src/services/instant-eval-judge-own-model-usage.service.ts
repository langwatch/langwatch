/**
 * An own decision model's provider tokens, written to the spend ledger under a request type of
 * their own so they never count against the Instant Evals free budget (ADR-193).
 */

import type { Logger } from "@langwatch/observability";
import type { Instant } from "@langwatch/time";

import type { InstantEvalDecisionModelAnswer } from "../channels/instant-eval-decision-model.channel.ts";
import type { InstantEvalProviderSpend } from "../channels/instant-eval-judge.channels.ts";
import { instantEvalJudgeSpendRequestId } from "../rules/instant-eval-judge-spend.rules.ts";

const OWN_DECISION_MODEL_REQUEST_TYPE = "instant_eval_decision_model";

export class InstantEvalJudgeOwnModelUsageService {
  private constructor(
    private readonly deps: {
      spend: InstantEvalProviderSpend | undefined;
      logger: Pick<Logger, "error">;
      now: () => Instant;
      mintRequestId: () => string;
    },
  ) {}

  static create(deps: {
    spend: InstantEvalProviderSpend | undefined;
    logger: Pick<Logger, "error">;
    now: () => Instant;
    mintRequestId: () => string;
  }): InstantEvalJudgeOwnModelUsageService {
    return new InstantEvalJudgeOwnModelUsageService(deps);
  }

  /** Best effort: the provider already billed the call, so a ledger failure is only logged. */
  async record({
    projectId,
    model,
    providerUsage,
    startedAt,
    requestKey,
  }: {
    projectId: string;
    model: string;
    providerUsage: InstantEvalDecisionModelAnswer["providerUsage"];
    startedAt: number;
    requestKey: string | undefined;
  }): Promise<void> {
    const { spend, logger, now, mintRequestId } = this.deps;
    if (!providerUsage || !spend) return;
    const occurredAt = now().epochMilliseconds;
    const callId = instantEvalJudgeSpendRequestId({ requestKey, mint: mintRequestId });
    const entry = {
      requestId: `${OWN_DECISION_MODEL_REQUEST_TYPE}:${callId}:${model}`,
      projectId,
      model,
      requestType: OWN_DECISION_MODEL_REQUEST_TYPE,
      usage: { input_tokens: providerUsage.inputTokens, output_tokens: providerUsage.outputTokens },
      durationMs: occurredAt - startedAt,
      occurredAt,
    };
    try {
      const { status } = await spend.recordProviderUsage(entry);
      if (status !== "recorded") {
        logger.error({ ...entry, status }, "own decision model usage not written to the ledger");
      }
    } catch (error) {
      logger.error({ ...entry, error }, "own decision model usage not written to the ledger");
    }
  }
}
