// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { AUTO_TOP_UP_DAILY_MAX, NANO_USD_PER_CENT } from "@langwatch/enterprise-billing-contract";
import { generate } from "@langwatch/ksuid";
import { createLogger } from "@langwatch/observability";
import { type Instant, nowInstant } from "@langwatch/time";

import type {
  AutoTopUpAgreementRecord,
  AutoTopUpAttemptRecord,
  CreditAutoTopUpRepository,
} from "../repositories/credit-auto-top-up.repository.ts";
import {
  chargedThisMonthCentsOf,
  countsTowardDayOf,
  limitReachedOf,
  utcDayStartOf,
  utcMonthOf,
  utcMonthStartOf,
} from "../rules/credit-auto-top-up.rules.ts";
import type { CreditAutoTopUpChargeService } from "./credit-auto-top-up-charge.service.ts";
import type { CreditAutoTopUpNoticeService } from "./credit-auto-top-up-notice.service.ts";

const logger = createLogger("langwatch:billing:creditAutoTopUpCheck");

type CreditAutoTopUpCheckOptions = Readonly<{
  agreements: CreditAutoTopUpRepository;
  released: (input: { organizationId: string }) => Promise<boolean>;
  /** The balance now; null when it could not be read, which never charges. */
  balance: (input: { organizationId: string }) => Promise<{ balanceNanoUsd: number | null }>;
  charges: CreditAutoTopUpChargeService;
  notices: CreditAutoTopUpNoticeService;
  now?: () => Instant;
}>;

/** After billable spend (ADR-253 decisions 5 to 7): one charge when the balance and limits allow. */
export class CreditAutoTopUpCheckService {
  private readonly now: () => Instant;

  private constructor(private readonly options: CreditAutoTopUpCheckOptions) {
    this.now = options.now ?? nowInstant;
  }

  static create(options: CreditAutoTopUpCheckOptions): CreditAutoTopUpCheckService {
    return new CreditAutoTopUpCheckService(options);
  }

  async check({ organizationId }: { organizationId: string }): Promise<void> {
    if (!(await this.options.released({ organizationId }))) return;
    const { agreements, charges } = this.options;
    const [agreement] = await agreements.findAgreements({ organizationId });
    if (agreement?.status !== "on") return;
    if (agreement.inFlightAttemptId) {
      await charges.driveInFlight({ agreement, attemptId: agreement.inFlightAttemptId });
      return;
    }
    const now = this.now();
    const need = await this.#need({ agreement, at: now });
    if (need.kind === "limit_reached") await this.#limitReached({ agreement, at: now });
    if (need.kind === "daily_max") {
      logger.warn({ organizationId }, "Auto top-up daily cap reached; nothing charged");
    }
    // An earlier agreement's charge Stripe has not answered: one in flight per organisation.
    if (need.kind === "busy") await charges.holdIfUnanswered({ agreement, attempt: need.attempt });
    if (need.kind !== "charge") return;
    const attempt = attemptOf({ agreement, at: now });
    const claimed = await agreements.claimAttempt({
      organizationId,
      agreementId: agreement.id,
      attempt,
    });
    if (!claimed) return;
    // Read again with the slot ours: a check that raced this one may have topped up meanwhile.
    const still = await this.#need({ agreement, at: now, excluding: attempt.id }).catch(
      async (error: unknown) => {
        // Unchecked, never sent: withdrawn, so a later check reads the balance again first.
        await charges.withdraw({ agreement, attempt });
        throw error;
      },
    );
    if (still.kind !== "charge") {
      await charges.withdraw({ agreement, attempt });
      // The last of the limit went to the racing top-up: the month's one email goes now.
      if (still.kind === "limit_reached") await this.#limitReached({ agreement, at: now });
      return;
    }
    if (!(await charges.charge({ agreement, attempt }))) return;
    if (still.chargedToday + 1 === AUTO_TOP_UP_DAILY_MAX) {
      await this.options.notices.alert({
        agreement,
        event: "auto_top_up_daily_max",
        stripeId: agreement.stripeCustomerId,
      });
    }
  }

  /** Whether the agreement should charge now; an unreadable balance throws, so the check retries. */
  async #need({
    agreement,
    at,
    excluding,
  }: {
    agreement: AutoTopUpAgreementRecord;
    at: Instant;
    excluding?: string;
  }): Promise<
    | Readonly<{ kind: "enough" | "limit_reached" | "daily_max" }>
    | Readonly<{ kind: "busy"; attempt: AutoTopUpAttemptRecord }>
    | Readonly<{ kind: "charge"; chargedToday: number }>
  > {
    const { organizationId } = agreement;
    const { balanceNanoUsd: balance } = await this.options.balance({ organizationId });
    if (balance === null) throw new Error("Auto top-up balance unreadable; the check is retried");
    if (balance >= agreement.thresholdUsdCents * NANO_USD_PER_CENT) return { kind: "enough" };
    const attempts = (
      await this.options.agreements.findAttemptsCountingFrom({
        organizationId,
        monthStart: utcMonthStartOf({ at }),
      })
    ).filter((attempt) => attempt.id !== excluding);
    const busy = attempts.find((each) => each.status === "charging");
    if (busy) return { kind: "busy", attempt: busy };
    const agreementIds = new Set([agreement.id]);
    const chargedThisMonthCents = chargedThisMonthCentsOf({ attempts, agreementIds, at });
    if (limitReachedOf({ agreement, chargedThisMonthCents })) return { kind: "limit_reached" };
    const dayStart = utcDayStartOf({ at }).epochMilliseconds;
    const chargedToday = attempts.filter(
      (attempt) =>
        attempt.startedAt.epochMilliseconds >= dayStart && countsTowardDayOf({ attempt }),
    ).length;
    if (chargedToday >= AUTO_TOP_UP_DAILY_MAX) return { kind: "daily_max" };
    return { kind: "charge", chargedToday };
  }

  /** One "monthly limit reached" email per agreement and month, and ops told with it. */
  async #limitReached({
    agreement,
    at,
  }: {
    agreement: AutoTopUpAgreementRecord;
    at: Instant;
  }): Promise<void> {
    const key = { organizationId: agreement.organizationId, agreementId: agreement.id };
    const month = utcMonthOf({ at });
    if (!(await this.options.agreements.claimLimitNotice({ ...key, month }))) return;
    // Not sent: the claim goes back, so the next check sends it once mail answers.
    if (!(await this.options.notices.limitReached({ agreement, at }))) {
      await this.options.agreements.releaseLimitNotice({ ...key, month });
      return;
    }
    await this.options.notices.alert({
      agreement,
      event: "auto_top_up_limit_reached",
      stripeId: agreement.stripeCustomerId,
    });
  }
}

/** A new attempt for the agreement's amount; its id is every Stripe call's idempotency key. */
function attemptOf({
  agreement,
  at,
}: {
  agreement: AutoTopUpAgreementRecord;
  at: Instant;
}): AutoTopUpAttemptRecord {
  return {
    id: generate("autotopupattempt").toString(),
    agreementId: agreement.id,
    organizationId: agreement.organizationId,
    amountUsdCents: agreement.amountUsdCents,
    chargedAmountMinor: agreement.chargedAmountMinor,
    chargedCurrency: agreement.chargedCurrency,
    status: "charging",
    stripeInvoiceId: null,
    confirmUrl: null,
    failureCode: null,
    startedAt: at,
    settledAt: null,
  };
}
