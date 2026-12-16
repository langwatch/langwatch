// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * Auto top-up of prepaid credits (ADR-253): records the agreement a paid checkout made, charges
 * the saved card the same amount plus tax when billable spend leaves the balance under the
 * threshold, and never retries a failed charge. Spec: specs/credits-auto-top-up.feature.
 */
import {
  AUTO_TOP_UP_CONFIRM_DAYS,
  AUTO_TOP_UP_DAILY_MAX,
  AUTO_TOP_UP_TERMS_VERSION,
  type AutoTopUpTurnOffResult,
  type AutoTopUpView,
  autoTopUpTermsOf,
  type Currency,
  NANO_USD_PER_CENT,
} from "@langwatch/enterprise-billing-contract";
import { generate } from "@langwatch/ksuid";
import { createLogger } from "@langwatch/observability";
import { type Instant, nowInstant } from "@langwatch/time";

import type { StripeInvoicesChannel } from "../channels/stripe-invoices.channel.ts";
import type { StripePaymentsChannel } from "../channels/stripe-payments.channel.ts";
import type {
  AutoTopUpAgreementRecord,
  AutoTopUpAttemptRecord,
  CreditAutoTopUpRepository,
} from "../repositories/credit-auto-top-up.repository.ts";
import {
  autoTopUpInvoiceOf,
  autoTopUpViewOf,
  chargedThisMonthCentsOf,
  limitReachedOf,
  countsTowardDayOf,
  type PurchaseReversal,
  utcDayStartOf,
  utcMonthOf,
  utcMonthStartOf,
} from "../rules/credit-auto-top-up.rules.ts";
import type { CreditCheckoutMetadata } from "../rules/credit-checkout.rules.ts";
import type { NotificationService } from "./billing-usage-notice.service.ts";
import { CreditAutoTopUpChargeService } from "./credit-auto-top-up-charge.service.ts";
import { CreditAutoTopUpEndService } from "./credit-auto-top-up-end.service.ts";
import {
  type AutoTopUpMail,
  CreditAutoTopUpNoticeService,
} from "./credit-auto-top-up-notice.service.ts";

const logger = createLogger("langwatch:billing:creditAutoTopUp");

/** An attempt with no answer is driven again by the sweep once it is this old. */
const UNANSWERED_AFTER_MS = 60_000;

/** A paid top-up as the purchase recorder takes it, keyed by its invoice. */
export type AutoTopUpRecordInput = Readonly<{
  eventId: string;
  organizationId: string;
  amountUsdCents: number;
  chargedAmountMinor: number;
  chargedCurrency: Currency;
  stripeInvoiceId: string;
  stripePaymentIntentId: string | null;
}>;

/** What recording a top-up found: a payment refunded or charged back already turns it off. */
export type AutoTopUpRecorded = Readonly<{ reversal: PurchaseReversal }>;

type CreditAutoTopUpOptions = Readonly<{
  agreements: CreditAutoTopUpRepository;
  /** The release flag; off, nothing is charged and agreements wait. */
  released: (input: { organizationId: string }) => Promise<boolean>;
  /** The balance now; null when it could not be read, which never charges. */
  balance: (input: { organizationId: string }) => Promise<{ balanceNanoUsd: number | null }>;
  invoices: Pick<
    StripeInvoicesChannel,
    "chargeAutoTopUp" | "voidInvoice" | "deleteDraftInvoice" | "getInvoice"
  >;
  payments: Pick<StripePaymentsChannel, "findSavedCards" | "detachCard">;
  /** Records the paid top-up as a purchase, once per invoice. */
  recordTopUp: (input: AutoTopUpRecordInput) => Promise<AutoTopUpRecorded>;
  mail: (mail: AutoTopUpMail) => Promise<void>;
  alerts?: Pick<NotificationService, "sendSlackCreditsPayment">;
  publicBaseUrl: string;
  now?: () => Instant;
}>;

export class CreditAutoTopUpService {
  private readonly now: () => Instant;

  private readonly notices: CreditAutoTopUpNoticeService;
  private readonly ends: CreditAutoTopUpEndService;
  private readonly charges: CreditAutoTopUpChargeService;

  private constructor(
    private readonly options: CreditAutoTopUpOptions,
    collaborators: Readonly<{
      notices: CreditAutoTopUpNoticeService;
      ends: CreditAutoTopUpEndService;
      charges: CreditAutoTopUpChargeService;
    }>,
  ) {
    this.now = options.now ?? nowInstant;
    this.notices = collaborators.notices;
    this.ends = collaborators.ends;
    this.charges = collaborators.charges;
  }

  static create(options: CreditAutoTopUpOptions): CreditAutoTopUpService {
    const { agreements, mail, alerts, publicBaseUrl, now } = options;
    const clock = now ? { now } : {};
    const notices = CreditAutoTopUpNoticeService.create({
      mail,
      publicBaseUrl,
      ...(alerts ? { alerts } : {}),
    });
    const ends = CreditAutoTopUpEndService.create({
      agreements,
      invoices: options.invoices,
      payments: options.payments,
      notices,
      ...clock,
    });
    const charges = CreditAutoTopUpChargeService.create({
      agreements,
      released: options.released,
      invoices: options.invoices,
      recordTopUp: options.recordTopUp,
      ends,
      notices,
      ...clock,
    });
    return new CreditAutoTopUpService(options, { notices, ends, charges });
  }

  /** Whether auto top-up is offered and charges for the organisation now. */
  released({ organizationId }: { organizationId: string }): Promise<boolean> {
    return this.options.released({ organizationId });
  }

  /** A paid checkout with auto top-up ticked: the agreement, once, with the card it saved. */
  async agreementPaid({
    checkout,
    checkoutSessionId,
    paymentIntentId,
    customerId,
  }: {
    checkout: CreditCheckoutMetadata;
    checkoutSessionId: string;
    paymentIntentId: string | null;
    customerId: string | null;
  }): Promise<void> {
    const threshold = checkout.autoTopUpThresholdUsdCents;
    const limit = checkout.autoTopUpMonthlyLimitUsdCents;
    if (threshold === undefined || limit === undefined) return;
    const { organizationId } = checkout;
    const [card] =
      paymentIntentId && customerId
        ? await this.options.payments.findSavedCards({ paymentIntentId })
        : [];
    if (!card || !customerId) {
      logger.error({ organizationId, checkoutSessionId }, "Auto top-up checkout saved no card");
      return;
    }
    const termsText = autoTopUpTermsOf({
      amountUsd: checkout.amountUsdCents / 100,
      thresholdUsd: threshold / 100,
      monthlyLimitUsd: limit / 100,
      chargedCurrency: checkout.chargedCurrency,
      chargedAmountMinor: checkout.chargedAmountMinor,
    });
    const { agreement, recorded, replaced } = await this.options.agreements.recordAgreement({
      organizationId,
      amountUsdCents: checkout.amountUsdCents,
      chargedAmountMinor: checkout.chargedAmountMinor,
      chargedCurrency: checkout.chargedCurrency,
      thresholdUsdCents: threshold,
      monthlyLimitUsdCents: limit,
      stripeCustomerId: customerId,
      stripePaymentMethodId: card.paymentMethodId,
      cardBrand: card.brand,
      cardLast4: card.last4,
      termsVersion: checkout.autoTopUpTermsVersion ?? AUTO_TOP_UP_TERMS_VERSION,
      termsText,
      agreedByUserId: checkout.purchasedByUserId ?? null,
      agreedAt: this.now(),
      stripeCheckoutSessionId: checkoutSessionId,
    });
    if (!recorded) return;
    logger.info({ organizationId, agreementId: agreement.id }, "Auto top-up turned on");
    for (const old of replaced) await this.ends.letGoReplaced({ agreement: old, keep: card });
    await this.notices.alert({ agreement, event: "auto_top_up_on", stripeId: checkoutSessionId });
  }

  /** After billable spend: charge once when the balance is under the threshold and limits allow. */
  async check({ organizationId }: { organizationId: string }): Promise<void> {
    if (!(await this.options.released({ organizationId }))) return;
    const [agreement] = await this.options.agreements.findAgreements({ organizationId });
    if (agreement?.status !== "on") return;
    if (agreement.inFlightAttemptId) {
      await this.charges.driveInFlight({ agreement, attemptId: agreement.inFlightAttemptId });
      return;
    }
    const now = this.now();
    const need = await this.#need({ agreement, at: now });
    if (need.kind === "limit_reached") await this.#limitReached({ agreement, at: now });
    if (need.kind === "daily_max") {
      logger.warn({ organizationId }, "Auto top-up daily cap reached; nothing charged");
    }
    if (need.kind !== "charge") return;
    const attempt = attemptOf({ agreement, at: now });
    const claimed = await this.options.agreements.claimAttempt({
      organizationId,
      agreementId: agreement.id,
      attempt,
    });
    if (!claimed) return;
    // Read again with the slot ours: a check that raced this one may have topped up meanwhile.
    const still = await this.#need({ agreement, at: now, excluding: attempt.id });
    if (still.kind !== "charge") {
      await this.charges.withdraw({ agreement, attempt });
      return;
    }
    await this.charges.charge({ agreement, attempt });
    if (still.chargedToday + 1 === AUTO_TOP_UP_DAILY_MAX) {
      await this.notices.alert({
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

  /** A top-up invoice paid, by our call or on its page: the purchase once, and back on. */
  async topUpInvoicePaid({
    eventId,
    invoiceId,
    paymentIntentId,
    metadata,
  }: {
    eventId: string;
    invoiceId: string;
    paymentIntentId: string | null;
    metadata: Readonly<Record<string, string>> | null | undefined;
  }): Promise<"handled" | "not_auto_top_up"> {
    const reading = autoTopUpInvoiceOf(metadata);
    if (reading.kind === "other") return "not_auto_top_up";
    if (reading.kind === "unreadable") {
      logger.error({ eventId, invoiceId }, "Auto top-up invoice metadata is unreadable");
      return "handled";
    }
    const { organizationId, attemptId, agreementId } = reading.invoice;
    const { reversal } = await this.options.recordTopUp({
      eventId,
      organizationId,
      amountUsdCents: reading.invoice.amountUsdCents,
      chargedAmountMinor: reading.invoice.chargedAmountMinor,
      chargedCurrency: reading.invoice.chargedCurrency,
      stripeInvoiceId: invoiceId,
      stripePaymentIntentId: paymentIntentId,
    });
    await this.charges.settled({ organizationId, agreementId, attemptId, invoiceId, reversal });
    return "handled";
  }

  /** A purchase charged back or refunded: an auto top-up's, or the one that turned it on, ends it. */
  async purchaseReversed(input: {
    purchases: readonly { organizationId: string; stripeCheckoutSessionId: string }[];
    reason: Exclude<PurchaseReversal, "none">;
  }): Promise<void> {
    await this.ends.purchaseReversed(input);
  }

  /** Turned off by a person: voids a waiting invoice, ends it and detaches the card. */
  async turnOff(input: {
    organizationId: string;
    byUserId: string | null;
  }): Promise<AutoTopUpTurnOffResult> {
    return this.ends.turnOff(input);
  }

  /** Every quarter hour: void what waited 7 days for the cardholder, drive what Stripe never answered. */
  async sweep(): Promise<{ voided: number; driven: number; failed: number }> {
    const now = this.now();
    const pausedBefore = now.subtract({ hours: 24 * AUTO_TOP_UP_CONFIRM_DAYS });
    const due = await this.options.agreements.findNeedingSweep({ pausedBefore });
    const outcome = { voided: 0, driven: 0, failed: 0 };
    for (const agreement of due) {
      try {
        if (agreement.status === "paused") {
          await this.ends.end({ agreement, reason: "not_confirmed", byUserId: null });
          outcome.voided++;
        } else if (agreement.inFlightAttemptId) {
          const [attempt] = await this.options.agreements.findAttempt({
            organizationId: agreement.organizationId,
            id: agreement.inFlightAttemptId,
          });
          const unanswered = attempt && now.since(attempt.startedAt).total("milliseconds");
          if (attempt && attempt.status === "charging" && (unanswered ?? 0) < UNANSWERED_AFTER_MS) {
            continue;
          }
          await this.charges.driveInFlight({ agreement, attemptId: agreement.inFlightAttemptId });
          outcome.driven++;
        }
      } catch (error) {
        outcome.failed++;
        logger.error(
          { error, organizationId: agreement.organizationId },
          "Auto top-up sweep failed",
        );
      }
    }
    return outcome;
  }

  /** The Credits box's auto top-up row. */
  async view({
    organizationId,
    offered,
  }: {
    organizationId: string;
    offered: boolean;
  }): Promise<AutoTopUpView> {
    const at = this.now();
    const agreements = await this.options.agreements.findAgreements({ organizationId });
    const attempts = agreements.length
      ? await this.options.agreements.findAttemptsCountingFrom({
          organizationId,
          monthStart: utcMonthStartOf({ at }),
        })
      : [];
    return autoTopUpViewOf({ offered, agreements, attempts, at });
  }

  /** The invoice ids of every auto top-up, so the Credits box can label those purchases. */
  async topUpInvoiceIds({ organizationId }: { organizationId: string }): Promise<Set<string>> {
    const attempts = await this.options.agreements.findAttemptsSince({
      organizationId,
      since: this.now().subtract({ hours: 24 * 400 }),
    });
    return new Set(
      attempts.flatMap((attempt) => (attempt.stripeInvoiceId ? [attempt.stripeInvoiceId] : [])),
    );
  }

  /** One "monthly limit reached" email per agreement and month, and ops told with it. */
  async #limitReached({
    agreement,
    at,
  }: {
    agreement: AutoTopUpAgreementRecord;
    at: Instant;
  }): Promise<void> {
    const claimed = await this.options.agreements.claimLimitNotice({
      organizationId: agreement.organizationId,
      agreementId: agreement.id,
      month: utcMonthOf({ at }),
    });
    if (!claimed) return;
    await this.notices.limitReached({ agreement, at });
    await this.notices.alert({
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
