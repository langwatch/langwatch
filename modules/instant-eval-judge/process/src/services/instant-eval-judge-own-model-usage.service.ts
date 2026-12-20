/**
 * An own decision model's provider tokens, written to the spend ledger under a request type of
 * their own, outside the Instant Evals free budget (ADR-193); a write that throws goes to the
 * worker. Spec: modules/instant-eval-judge/specs/instant-eval-judge-own-model-spend.feature
 */
import type { GatewayProviderUsage } from "@langwatch/gateway-contract";
import type { Logger } from "@langwatch/observability";
import type { Instant } from "@langwatch/time";

import type { InstantEvalDecisionModelAnswer } from "../channels/instant-eval-decision-model.channel.ts";
import type { InstantEvalProviderSpend } from "../channels/instant-eval-judge.channels.ts";
import { instantEvalJudgeSpendRequestId } from "../rules/instant-eval-judge-spend.rules.ts";

const OWN_DECISION_MODEL_REQUEST_TYPE = "instant_eval_decision_model";
const NOT_WRITTEN = "own decision model usage not written to the ledger";
/** How long a call waits on its hand-off before it answers anyway; a late send still lands once. */
const HAND_OFF_TIMEOUT_MS = 5_000;

/** The module's own durable hand-off: a command the worker retries through the outbox. */
export interface OwnModelUsageHandOff {
  requestWrite(input: { entry: GatewayProviderUsage }): Promise<void>;
}

type OwnModelUsageDeps = {
  spend: InstantEvalProviderSpend | undefined;
  /** Absent where a suite composes none: a write that throws is then only logged. */
  handOff?: OwnModelUsageHandOff | undefined;
  logger: Pick<Logger, "warn" | "error">;
  now: () => Instant;
  mintRequestId: () => string;
  handOffTimeoutMs?: number;
};

export class InstantEvalJudgeOwnModelUsageService {
  private constructor(private readonly deps: OwnModelUsageDeps) {}

  static create(deps: OwnModelUsageDeps): InstantEvalJudgeOwnModelUsageService {
    return new InstantEvalJudgeOwnModelUsageService(deps);
  }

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
      // No spend pipeline, or a project with no team to bill: no retry can change either.
      if (status !== "recorded") logger.error({ ...entry, status }, NOT_WRITTEN);
    } catch (error) {
      await this.retryLater({ entry, error });
    }
  }

  /** The worker's retry of one handed-off usage: a throw is retried by the outbox. */
  async writeHandedOff({ entry }: { entry: GatewayProviderUsage }): Promise<void> {
    const { spend, logger } = this.deps;
    if (!spend) {
      logger.error({ ...entry, status: "unavailable" }, NOT_WRITTEN);
      return;
    }
    const { status } = await spend.recordProviderUsage(entry);
    if (status !== "recorded") logger.error({ ...entry, status }, NOT_WRITTEN);
  }

  /** Hands a failed write to the worker; only a hand-off that fails too is logged and left. */
  private async retryLater({
    entry,
    error,
  }: {
    entry: GatewayProviderUsage;
    error: unknown;
  }): Promise<void> {
    const { handOff, logger, handOffTimeoutMs = HAND_OFF_TIMEOUT_MS } = this.deps;
    try {
      if (!handOff) throw new Error("no own model usage hand-off is composed");
      await withinMs({ work: handOff.requestWrite({ entry }), ms: handOffTimeoutMs });
      logger.warn({ ...entry, error }, "own decision model usage handed to the worker to retry");
    } catch (handOffError) {
      logger.error({ ...entry, error, reason: handOffError }, NOT_WRITTEN);
    }
  }
}

/** The work's answer, or a refusal once `ms` pass; the work itself carries on. */
function withinMs({ work, ms }: { work: Promise<void>; ms: number }): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`the hand-off did not answer within ${ms} ms`)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}
