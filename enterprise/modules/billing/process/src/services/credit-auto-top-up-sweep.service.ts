// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { AUTO_TOP_UP_CONFIRM_DAYS } from "@langwatch/enterprise-billing-contract";
import { createLogger } from "@langwatch/observability";
import { type Instant, nowInstant } from "@langwatch/time";

import type {
  AutoTopUpAgreementRecord,
  CreditAutoTopUpRepository,
} from "../repositories/credit-auto-top-up.repository.ts";
import type { CreditAutoTopUpChargeService } from "./credit-auto-top-up-charge.service.ts";
import type { CreditAutoTopUpEndService } from "./credit-auto-top-up-end.service.ts";

const logger = createLogger("langwatch:billing:creditAutoTopUpSweep");

/** An attempt with no answer is driven again by the sweep once it is this old. */
const UNANSWERED_AFTER_MS = 60_000;
/** Agreements read per page; the sweep pages by id, so held ones never hide the rest. */
const SWEEP_PAGE = 500;

type SweepOutcome = { voided: number; driven: number; mailed: number; failed: number };

type CreditAutoTopUpSweepOptions = Readonly<{
  agreements: CreditAutoTopUpRepository;
  charges: CreditAutoTopUpChargeService;
  ends: CreditAutoTopUpEndService;
  now?: () => Instant;
}>;

/**
 * Every quarter hour (ADR-253): void what waited 7 days for the cardholder, mail a pay link that
 * did not go out, drive what Stripe never answered.
 */
export class CreditAutoTopUpSweepService {
  private readonly now: () => Instant;

  private constructor(private readonly options: CreditAutoTopUpSweepOptions) {
    this.now = options.now ?? nowInstant;
  }

  static create(options: CreditAutoTopUpSweepOptions): CreditAutoTopUpSweepService {
    return new CreditAutoTopUpSweepService(options);
  }

  async sweep(): Promise<SweepOutcome> {
    const now = this.now();
    const pausedBefore = now.subtract({ hours: 24 * AUTO_TOP_UP_CONFIRM_DAYS });
    const outcome = { voided: 0, driven: 0, mailed: 0, failed: 0 };
    let afterId: string | null = null;
    let page: AutoTopUpAgreementRecord[] = [];
    do {
      page = await this.options.agreements.findNeedingSweep({
        pausedBefore,
        afterId,
        limit: SWEEP_PAGE,
      });
      for (const agreement of page) await this.#sweepOne({ agreement, now, pausedBefore, outcome });
      afterId = page.at(-1)?.id ?? afterId;
    } while (page.length === SWEEP_PAGE);
    return outcome;
  }

  async #sweepOne({
    agreement,
    now,
    pausedBefore,
    outcome,
  }: {
    agreement: AutoTopUpAgreementRecord;
    now: Instant;
    pausedBefore: Instant;
    outcome: SweepOutcome;
  }): Promise<void> {
    try {
      if (agreement.status === "paused") {
        await this.#sweepPaused({ agreement, pausedBefore, outcome });
        return;
      }
      if (!agreement.inFlightAttemptId) return;
      const [attempt] = await this.options.agreements.findAttempt({
        organizationId: agreement.organizationId,
        id: agreement.inFlightAttemptId,
      });
      const unanswered = attempt && now.since(attempt.startedAt).total("milliseconds");
      if (attempt && attempt.status === "charging" && (unanswered ?? 0) < UNANSWERED_AFTER_MS) {
        return;
      }
      await this.options.charges.driveInFlight({
        agreement,
        attemptId: agreement.inFlightAttemptId,
      });
      outcome.driven++;
    } catch (error) {
      outcome.failed++;
      logger.error({ error, organizationId: agreement.organizationId }, "Auto top-up sweep failed");
    }
  }

  /** Past 7 days, ended only if this pause still stands (paid meanwhile, it stays on); else mailed. */
  async #sweepPaused({
    agreement,
    pausedBefore,
    outcome,
  }: {
    agreement: AutoTopUpAgreementRecord;
    pausedBefore: Instant;
    outcome: SweepOutcome;
  }): Promise<void> {
    const pausedBy = agreement.inFlightAttemptId;
    if (!pausedBy) return;
    const due = (agreement.pausedAt?.epochMilliseconds ?? 0) < pausedBefore.epochMilliseconds;
    if (due) {
      const reason = "not_confirmed";
      if (await this.options.ends.end({ agreement, reason, byUserId: null, pausedBy })) {
        outcome.voided++;
      }
      return;
    }
    const { organizationId } = agreement;
    const [attempt] = await this.options.agreements.findAttempt({ organizationId, id: pausedBy });
    if (attempt?.status !== "needs_confirmation") return;
    await this.options.charges.mailConfirm({ agreement, attempt });
    outcome.mailed++;
  }
}
