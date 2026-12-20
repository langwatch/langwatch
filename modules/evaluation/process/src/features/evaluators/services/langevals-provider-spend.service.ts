/**
 * Writes the provider usage langevals reports to the gateway spend ledger (ADR-193). A throw
 * never fails the evaluation: the usage goes to the worker, which retries it until it lands or
 * ends dead in the outbox. Spec: modules/evaluation/specs/evaluation-provider-spend.feature
 */
import type { GatewayProviderUsage } from "@langwatch/gateway-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type { EvaluationProviderSpend } from "../../../channels/evaluation.channels.ts";
import { langevalsProviderUsagesOf } from "../../../rules/langevals-provider-usage.rules.ts";

const defaultLogger = createLogger("langwatch:evaluation:provider-spend");

const NOT_WRITTEN = "langevals provider usage not written to the ledger";
/** How long a call waits on its hand-off before it answers anyway; a late send still lands once. */
const HAND_OFF_TIMEOUT_MS = 5_000;

/** The module's own durable hand-off: a command the worker retries through the outbox. */
export interface LangevalsUsageHandOff {
  requestWrite(input: { entry: GatewayProviderUsage }): Promise<void>;
}

export class LangevalsProviderSpendService {
  static create(input: {
    spend: EvaluationProviderSpend;
    handOff: LangevalsUsageHandOff;
    logger?: Logger;
    handOffTimeoutMs?: number;
  }): LangevalsProviderSpendService {
    return new LangevalsProviderSpendService({
      spend: input.spend,
      handOff: input.handOff,
      logger: input.logger ?? defaultLogger,
      handOffTimeoutMs: input.handOffTimeoutMs ?? HAND_OFF_TIMEOUT_MS,
    });
  }

  private constructor(
    private readonly deps: {
      spend: EvaluationProviderSpend;
      handOff: LangevalsUsageHandOff;
      logger: Logger;
      handOffTimeoutMs: number;
    },
  ) {}

  async record(input: {
    usage: unknown;
    projectId: string;
    requestType: string;
    requestKey: string;
    durationMs: number;
  }): Promise<void> {
    const entries = langevalsProviderUsagesOf({
      ...input,
      occurredAt: nowInstant().epochMilliseconds,
    });
    // Side by side, so a call with several models waits on one hand-off bound, not one per model.
    await Promise.all(entries.map((entry) => this.recordOne({ entry })));
  }

  private async recordOne({ entry }: { entry: GatewayProviderUsage }): Promise<void> {
    try {
      const { status } = await this.deps.spend.recordProviderUsage(entry);
      // No spend pipeline, or a project with no team to bill: no retry can change either.
      if (status !== "recorded") this.deps.logger.error({ ...entry, status }, NOT_WRITTEN);
    } catch (error) {
      await this.retryLater({ entry, error });
    }
  }

  /** The worker's retry of one handed-off usage: a throw is retried by the outbox. */
  async writeHandedOff({ entry }: { entry: GatewayProviderUsage }): Promise<void> {
    const { status } = await this.deps.spend.recordProviderUsage(entry);
    if (status !== "recorded") this.deps.logger.error({ ...entry, status }, NOT_WRITTEN);
  }

  /** Hands a failed write to the worker; only a hand-off that fails too is logged and left. */
  private async retryLater({
    entry,
    error,
  }: {
    entry: GatewayProviderUsage;
    error: unknown;
  }): Promise<void> {
    const { handOff, logger, handOffTimeoutMs } = this.deps;
    try {
      await withinMs({ work: handOff.requestWrite({ entry }), ms: handOffTimeoutMs });
      logger.warn({ ...entry, error }, "langevals provider usage handed to the worker to retry");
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
