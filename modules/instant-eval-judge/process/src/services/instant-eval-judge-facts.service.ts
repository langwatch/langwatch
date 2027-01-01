import type {
  InstantEvalJudgeLedgerSpend,
  InstantEvalJudgeLedgerSpendCopy,
  InstantEvalJudgeMonthlyMaximum,
  InstantEvalJudgeMonthlyMaximumWrite,
  InstantEvalJudgeSpendTotal,
} from "@langwatch/instant-eval-judge-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import { nowInstant, type Instant } from "@langwatch/time";

import type {
  InstantEvalJudgeSpendRow,
  InstantEvalJudgeSpendWrite,
} from "../repositories/instant-eval-judge-spend.repository.ts";
import type { InstantEvalJudgeUsageBilling } from "../repositories/instant-eval-judge-usage-billing.repository.ts";
import type { InstantEvalJudgeRepositories } from "../repositories/instant-eval-judge.repositories.ts";
import {
  instantEvalJudgeNanoUsdOf,
  instantEvalJudgeUsdOf,
} from "../rules/instant-eval-judge-budget.rules.ts";
import { InstantEvalJudgeCallHoldService } from "./instant-eval-judge-call-hold.service.ts";

type InstantEvalJudgeFactRepositories = Pick<
  InstantEvalJudgeRepositories,
  "usageBilling" | "spend" | "holds"
>;

const defaultLogger: Logger = createLogger("langwatch:instant-eval-judge:facts");

/**
 * Folds billing's usage-billed fact and the judge's spend into its own tables, and reads them back
 * (ADR-174 decisions 13, 17); project placement is read through shares (R40). Every fold is safe
 * to repeat: a peer event is delivered at least once and never deduplicated for a subscriber.
 */
export class InstantEvalJudgeFactsService {
  private constructor(
    private readonly repositories: InstantEvalJudgeFactRepositories,
    private readonly logger: Pick<Logger, "error">,
    private readonly now: () => Instant,
  ) {}

  static create({
    repositories,
    logger = defaultLogger,
    now = nowInstant,
  }: {
    repositories: InstantEvalJudgeFactRepositories;
    logger?: Pick<Logger, "error">;
    now?: () => Instant;
  }): InstantEvalJudgeFactsService {
    return new InstantEvalJudgeFactsService(repositories, logger, now);
  }

  /** Billing's usage-billing fact, real or catch-up; the newest stamp wins. */
  usageBillingChanged({
    organizationId,
    usageBilled,
    occurredAt,
    fromCatchUp,
  }: {
    organizationId: string;
    usageBilled: boolean;
    occurredAt: number;
    fromCatchUp: boolean;
  }): Promise<void> {
    return this.repositories.usageBilling.upsert({
      organizationId,
      usageBilled,
      occurredAtMs: occurredAt,
      fromCatchUp,
    });
  }

  /**
   * One row per request; a request already recorded keeps its first row. Once the row counts, it
   * is posted and the hold that stood for it released (ADR-174 decision 8).
   */
  async recordSpend({
    holdId,
    ...row
  }: InstantEvalJudgeSpendRow & {
    holdId?: string | undefined;
  }): Promise<InstantEvalJudgeSpendWrite> {
    const write = await this.repositories.spend.create(row);
    await this.#post({ ...row, holdId });
    return write;
  }

  /**
   * A repeat posts again, which only counts the row twice for calls already out. A store that
   * fails leaves the hold to lapse: never a reason to retry a row already written.
   */
  async #post({
    organizationId,
    requestId,
    spendNanoUsd,
    holdId,
  }: InstantEvalJudgeSpendRow & { holdId?: string | undefined }): Promise<void> {
    try {
      await InstantEvalJudgeCallHoldService.post({
        holds: this.repositories.holds,
        organizationId,
        nanoUsd: Number(spendNanoUsd),
        ...(holdId === undefined ? {} : { holdId }),
      });
    } catch (error) {
      this.logger.error(
        { error, organizationId, requestId, holdId },
        "Instant Evals spend row landed but its free budget hold was not released; it lapses",
      );
    }
  }

  /**
   * The spend catch-up's copy of one confirmed ledger row (ADR-174 decision 17). It goes straight
   * to the spend table, since the ledger already holds the row a priced fact would write.
   */
  async copyLedgerSpend({
    organizationId,
    requestId,
    spendNanoUsd,
    occurredAt,
  }: InstantEvalJudgeLedgerSpend): Promise<InstantEvalJudgeLedgerSpendCopy> {
    const row = {
      organizationId,
      requestId,
      spendNanoUsd: BigInt(spendNanoUsd),
      occurredAtMs: occurredAt,
    };
    const { outcome } = await this.repositories.spend.create(row);
    if (outcome === "recorded") await this.#post(row);
    return { outcome: outcome === "recorded" ? "copied" : "already_held" };
  }

  getUsageBilling({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<InstantEvalJudgeUsageBilling> {
    return this.repositories.usageBilling.getUsageBilling({ organizationId });
  }

  getSpendTotal({ organizationId }: { organizationId: string }): Promise<{ spendNanoUsd: bigint }> {
    return this.repositories.spend.getTotal({ organizationId });
  }

  /** What a peer's budget counts, in a number: far below 2^53 nano USD for any budget. */
  async getSpendTotalNanoUsd({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<InstantEvalJudgeSpendTotal> {
    const { monthlyMaximumUsd } = await this.getMonthlyMaximum({ organizationId });
    const spendNanoUsd = await this.#spentNanoUsdOf({ organizationId, monthlyMaximumUsd });
    return { spendNanoUsd, ...(monthlyMaximumUsd === null ? {} : { monthlyMaximumUsd }) };
  }

  /** The maximum that applies: none for an organization billed by usage, whatever staff set. */
  async getMonthlyMaximum({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<{ monthlyMaximumUsd: number | null }> {
    const { monthlyMaximumUsd, isUsageBilled } = await this.#maximumOf({ organizationId });
    return { monthlyMaximumUsd: isUsageBilled ? null : monthlyMaximumUsd };
  }

  async setMonthlyMaximum({
    organizationId,
    monthlyMaximumUsd,
  }: InstantEvalJudgeMonthlyMaximumWrite): Promise<InstantEvalJudgeMonthlyMaximum> {
    await this.repositories.usageBilling.setMonthlyMaximum({
      organizationId,
      monthlyMaximumNanoUsd:
        monthlyMaximumUsd === null ? null : instantEvalJudgeNanoUsdOf({ usd: monthlyMaximumUsd }),
    });
    const maximum = await this.#maximumOf({ organizationId });
    return { ...maximum, spendNanoUsd: await this.#spentNanoUsdOf({ organizationId, ...maximum }) };
  }

  async #maximumOf({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<Pick<InstantEvalJudgeMonthlyMaximum, "monthlyMaximumUsd" | "isUsageBilled">> {
    const { usageBilling } = this.repositories;
    const { monthlyMaximumNanoUsd } = await usageBilling.getMonthlyMaximum({ organizationId });
    const billing = await usageBilling.getUsageBilling({ organizationId });
    return {
      monthlyMaximumUsd:
        monthlyMaximumNanoUsd === undefined
          ? null
          : instantEvalJudgeUsdOf({ nanoUsd: monthlyMaximumNanoUsd }),
      isUsageBilled: billing.outcome === "folded" && billing.fact.usageBilled,
    };
  }

  async #spentNanoUsdOf({
    organizationId,
    monthlyMaximumUsd,
  }: {
    organizationId: string;
    monthlyMaximumUsd: number | null;
  }): Promise<number> {
    const { spend } = this.repositories;
    const { spendNanoUsd } = await InstantEvalJudgeCallHoldService.spentOf({
      spend,
      organizationId,
      isMonthly: monthlyMaximumUsd !== null,
      now: this.now(),
    });
    return Number(spendNanoUsd);
  }
}
