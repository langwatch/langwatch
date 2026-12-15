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
  type AutoTopUpEndReason,
  type AutoTopUpTurnOffResult,
  type AutoTopUpView,
  autoTopUpTermsOf,
  type Currency,
  formatPrice,
  NANO_USD_PER_CENT,
} from "@langwatch/enterprise-billing-contract";
import { generate } from "@langwatch/ksuid";
import type { CreditsAutoTopUpEmailProps } from "@langwatch/mail";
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
  AUTO_TOP_UP_LINE_NAME,
  autoTopUpInvoiceMetadataOf,
  autoTopUpInvoiceOf,
  autoTopUpViewOf,
  chargedThisMonthCentsOf,
  emailDateOf,
  limitReachedOf,
  nextUtcMonthStartOf,
  utcDayStartOf,
  utcMonthOf,
  utcMonthStartOf,
} from "../rules/credit-auto-top-up.rules.ts";
import { type CreditCheckoutMetadata, creditPageUrlOf } from "../rules/credit-checkout.rules.ts";
import type { CreditsPaymentAlert, NotificationService } from "./billing-usage-notice.service.ts";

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

/** One auto top-up email for an organisation's billing people; the name is filled in on sending. */
export type AutoTopUpMail = Readonly<{
  organizationId: string;
  email: DistributiveOmit<CreditsAutoTopUpEmailProps, "organizationName">;
}>;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

type CreditAutoTopUpOptions = Readonly<{
  agreements: CreditAutoTopUpRepository;
  /** The release flag; off, nothing is charged and agreements wait. */
  released: (input: { organizationId: string }) => Promise<boolean>;
  /** The balance now; null when it could not be read, which never charges. */
  balance: (input: { organizationId: string }) => Promise<{ balanceNanoUsd: number | null }>;
  invoices: Pick<StripeInvoicesChannel, "chargeAutoTopUp" | "voidInvoice" | "deleteDraftInvoice">;
  payments: Pick<StripePaymentsChannel, "findSavedCards" | "detachCard">;
  /** Records the paid top-up as a purchase, once per invoice. */
  recordTopUp: (input: AutoTopUpRecordInput) => Promise<void>;
  mail: (mail: AutoTopUpMail) => Promise<void>;
  alerts?: Pick<NotificationService, "sendSlackCreditsPayment">;
  publicBaseUrl: string;
  now?: () => Instant;
}>;

export class CreditAutoTopUpService {
  private readonly now: () => Instant;

  private constructor(private readonly options: CreditAutoTopUpOptions) {
    this.now = options.now ?? nowInstant;
  }

  static create(options: CreditAutoTopUpOptions): CreditAutoTopUpService {
    return new CreditAutoTopUpService(options);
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
    for (const old of replaced)
      await this.#letGo({ agreement: old, keepCard: card.paymentMethodId });
    await this.#alert({ agreement, event: "auto_top_up_on", stripeId: checkoutSessionId });
  }

  /** After billable spend: charge once when the balance is under the threshold and limits allow. */
  async check({ organizationId }: { organizationId: string }): Promise<void> {
    if (!(await this.options.released({ organizationId }))) return;
    const [agreement] = await this.options.agreements.findAgreements({ organizationId });
    if (agreement?.status !== "on") return;
    if (agreement.inFlightAttemptId) {
      await this.#driveInFlight({ agreement, attemptId: agreement.inFlightAttemptId });
      return;
    }
    const { balanceNanoUsd: balance } = await this.options.balance({ organizationId });
    if (balance === null || balance >= agreement.thresholdUsdCents * NANO_USD_PER_CENT) return;

    const now = this.now();
    const attempts = await this.options.agreements.findAttemptsSince({
      organizationId,
      since: utcMonthStartOf({ at: now }),
    });
    const chargedThisMonthCents = chargedThisMonthCentsOf({
      attempts,
      agreementIds: new Set([agreement.id]),
      at: now,
    });
    if (limitReachedOf({ agreement, chargedThisMonthCents })) {
      await this.#limitReached({ agreement, at: now });
      return;
    }
    const dayStart = utcDayStartOf({ at: now }).epochMilliseconds;
    const today = attempts.filter((attempt) => attempt.startedAt.epochMilliseconds >= dayStart);
    if (today.length >= AUTO_TOP_UP_DAILY_MAX) {
      logger.warn({ organizationId }, "Auto top-up daily cap reached; nothing charged");
      return;
    }
    const attempt: AutoTopUpAttemptRecord = {
      id: generate("autotopupattempt").toString(),
      agreementId: agreement.id,
      organizationId,
      amountUsdCents: agreement.amountUsdCents,
      chargedAmountMinor: agreement.chargedAmountMinor,
      chargedCurrency: agreement.chargedCurrency,
      status: "charging",
      stripeInvoiceId: null,
      confirmUrl: null,
      failureCode: null,
      startedAt: now,
      settledAt: null,
    };
    const claimed = await this.options.agreements.claimAttempt({
      organizationId,
      agreementId: agreement.id,
      attempt,
    });
    if (!claimed) return;
    await this.#charge({ agreement, attempt });
    if (today.length + 1 === AUTO_TOP_UP_DAILY_MAX) {
      await this.#alert({
        agreement,
        event: "auto_top_up_daily_max",
        stripeId: agreement.stripeCustomerId,
      });
    }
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
    await this.options.recordTopUp({
      eventId,
      organizationId,
      amountUsdCents: reading.invoice.amountUsdCents,
      chargedAmountMinor: reading.invoice.chargedAmountMinor,
      chargedCurrency: reading.invoice.chargedCurrency,
      stripeInvoiceId: invoiceId,
      stripePaymentIntentId: paymentIntentId,
    });
    await this.#settled({ organizationId, agreementId, attemptId, invoiceId });
    return "handled";
  }

  /** A purchase charged back or refunded: an auto top-up's, or the one that turned it on, ends it. */
  async purchaseReversed({
    purchases,
    reason,
  }: {
    purchases: readonly { organizationId: string; stripeCheckoutSessionId: string }[];
    reason: Extract<AutoTopUpEndReason, "disputed" | "refunded">;
  }): Promise<void> {
    for (const purchase of purchases) {
      const { organizationId, stripeCheckoutSessionId: key } = purchase;
      const [attempt] = await this.options.agreements.findAttemptByInvoice({
        stripeInvoiceId: key,
      });
      const agreements = await this.options.agreements.findAgreements({ organizationId });
      const agreement = agreements.find(
        (each) => each.id === attempt?.agreementId || each.stripeCheckoutSessionId === key,
      );
      if (agreement) await this.#end({ agreement, reason, byUserId: null });
    }
  }

  /** Turned off by a person: ends it, voids a waiting invoice and detaches the card. */
  async turnOff({
    organizationId,
    byUserId,
  }: {
    organizationId: string;
    byUserId: string | null;
  }): Promise<AutoTopUpTurnOffResult> {
    const agreements = await this.options.agreements.findAgreements({ organizationId });
    for (const agreement of agreements.filter((each) => each.status !== "ended")) {
      await this.#end({ agreement, reason: "turned_off", byUserId });
    }
    return { status: agreements.length === 0 ? "never" : "off" };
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
          await this.#end({ agreement, reason: "not_confirmed", byUserId: null });
          outcome.voided++;
        } else if (agreement.inFlightAttemptId) {
          const [attempt] = await this.options.agreements.findAttempt({
            organizationId: agreement.organizationId,
            id: agreement.inFlightAttemptId,
          });
          const unanswered = attempt && now.epochMilliseconds - attempt.startedAt.epochMilliseconds;
          if (attempt && attempt.status === "charging" && (unanswered ?? 0) < UNANSWERED_AFTER_MS) {
            continue;
          }
          await this.#driveInFlight({ agreement, attemptId: agreement.inFlightAttemptId });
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
      ? await this.options.agreements.findAttemptsSince({
          organizationId,
          since: utcMonthStartOf({ at }).subtract({ hours: 24 * AUTO_TOP_UP_CONFIRM_DAYS }),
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

  async #driveInFlight({
    agreement,
    attemptId,
  }: {
    agreement: AutoTopUpAgreementRecord;
    attemptId: string;
  }): Promise<void> {
    const { organizationId } = agreement;
    const [attempt] = await this.options.agreements.findAttempt({ organizationId, id: attemptId });
    if (attempt?.status === "charging") {
      await this.#charge({ agreement, attempt });
      return;
    }
    // Settled already, or a claim with no attempt row: free the slot for the next need.
    if (attempt?.status !== "needs_confirmation") {
      await this.options.agreements.releaseClaim({
        organizationId,
        agreementId: agreement.id,
        attemptId,
      });
    }
  }

  async #charge({
    agreement,
    attempt,
  }: {
    agreement: AutoTopUpAgreementRecord;
    attempt: AutoTopUpAttemptRecord;
  }): Promise<void> {
    const { organizationId } = agreement;
    const charge = await this.options.invoices
      .chargeAutoTopUp({
        customerId: agreement.stripeCustomerId,
        paymentMethodId: agreement.stripePaymentMethodId,
        amountMinor: attempt.chargedAmountMinor,
        currency: attempt.chargedCurrency.toLowerCase(),
        description: AUTO_TOP_UP_LINE_NAME,
        metadata: autoTopUpInvoiceMetadataOf({ attempt }),
        idempotencyKey: attempt.id,
      })
      .catch((error: unknown) => {
        // No answer is not a failure: the attempt stays in flight and is driven again.
        logger.error(
          { error, organizationId, attemptId: attempt.id },
          "Auto top-up charge got no answer",
        );
        return null;
      });
    if (!charge) return;
    const update = (patch: Parameters<CreditAutoTopUpRepository["updateAttempt"]>[0]["patch"]) =>
      this.options.agreements.updateAttempt({ organizationId, id: attempt.id, patch });
    await update({ stripeInvoiceId: charge.invoiceId, confirmUrl: charge.confirmUrl });

    if (charge.outcome === "paid") {
      await this.options.recordTopUp({
        eventId: `auto_top_up:${attempt.id}`,
        organizationId,
        amountUsdCents: attempt.amountUsdCents,
        chargedAmountMinor: attempt.chargedAmountMinor,
        chargedCurrency: attempt.chargedCurrency,
        stripeInvoiceId: charge.invoiceId,
        stripePaymentIntentId: charge.paymentIntentId,
      });
      await this.#settled({
        organizationId,
        agreementId: agreement.id,
        attemptId: attempt.id,
        invoiceId: charge.invoiceId,
      });
      const tax = formatPrice({ cents: charge.taxMinor ?? 0, currency: attempt.chargedCurrency });
      await this.#alert({
        agreement,
        event: "auto_top_up_charged",
        stripeId: charge.invoiceId,
        amount: `${this.#chargeOf(attempt)} plus ${tax} tax`,
      });
      return;
    }
    if (charge.outcome === "needs_confirmation") {
      await update({ status: "needs_confirmation", failureCode: charge.failureCode });
      await this.options.agreements.pause({
        organizationId,
        agreementId: agreement.id,
        at: this.now(),
      });
      if (charge.confirmUrl) {
        await this.#mail({
          organizationId,
          email: {
            kind: "confirm_payment",
            actionUrl: charge.confirmUrl,
            charge: this.#chargeOf(attempt),
            creditUsd: usdOf(attempt.amountUsdCents),
            confirmBy: emailDateOf({
              at: this.now().add({ hours: 24 * AUTO_TOP_UP_CONFIRM_DAYS }),
            }),
          },
        });
      }
      await this.#alert({
        agreement,
        event: "auto_top_up_needs_confirmation",
        stripeId: charge.invoiceId,
        reason: charge.failureCode,
      });
      return;
    }
    // Declined, short of funds or not taxable: never retried (decision 8).
    await this.#discard({ invoiceId: charge.invoiceId, draft: charge.outcome === "not_taxable" });
    await update({ status: "declined", failureCode: charge.failureCode, settledAt: this.now() });
    await this.#end({
      agreement,
      reason: "declined",
      byUserId: null,
      failureCode: charge.failureCode,
    });
  }

  /** The top-up is recorded: the attempt is paid, a pause lifts, the slot frees. */
  async #settled({
    organizationId,
    agreementId,
    attemptId,
    invoiceId,
  }: {
    organizationId: string;
    agreementId: string;
    attemptId: string;
    invoiceId: string;
  }): Promise<void> {
    const { agreements } = this.options;
    await agreements.updateAttempt({
      organizationId,
      id: attemptId,
      patch: { status: "paid", stripeInvoiceId: invoiceId, settledAt: this.now() },
    });
    // Confirmed on the page: the cardholder confirmed this agreement, so it is on again.
    await agreements.resume({ organizationId, agreementId });
    await agreements.releaseClaim({ organizationId, agreementId, attemptId });
  }

  /** Ends an agreement once: a waiting invoice voided, the card detached, everyone told. */
  async #end({
    agreement,
    reason,
    byUserId,
    failureCode = null,
  }: {
    agreement: AutoTopUpAgreementRecord;
    reason: AutoTopUpEndReason;
    byUserId: string | null;
    failureCode?: string | null;
  }): Promise<void> {
    const { organizationId } = agreement;
    const ended = await this.options.agreements.end({
      organizationId,
      agreementId: agreement.id,
      reason,
      at: this.now(),
      byUserId,
    });
    if (!ended) return;
    logger.info({ organizationId, agreementId: agreement.id, reason }, "Auto top-up turned off");
    await this.#letGo({ agreement });
    if (reason === "declined" || reason === "not_confirmed") {
      await this.#mail({
        organizationId,
        email: {
          kind: "turned_off",
          reason,
          actionUrl: creditPageUrlOf({
            publicBaseUrl: this.options.publicBaseUrl,
            returnTo: "billing",
          }),
          charge: this.#chargeOf(agreement),
          creditUsd: usdOf(agreement.amountUsdCents),
        },
      });
    }
    await this.#alert({
      agreement,
      event: "auto_top_up_off",
      stripeId: agreement.stripeCustomerId,
      reason: failureCode ?? reason,
    });
  }

  /** An ended agreement lets go: its waiting invoice voided, its card detached unless kept. */
  async #letGo({
    agreement,
    keepCard,
  }: {
    agreement: AutoTopUpAgreementRecord;
    keepCard?: string;
  }): Promise<void> {
    const { organizationId } = agreement;
    if (agreement.inFlightAttemptId) {
      const [attempt] = await this.options.agreements.findAttempt({
        organizationId,
        id: agreement.inFlightAttemptId,
      });
      if (attempt?.status === "needs_confirmation" && attempt.stripeInvoiceId) {
        await this.#discard({ invoiceId: attempt.stripeInvoiceId, draft: false });
        await this.options.agreements.updateAttempt({
          organizationId,
          id: attempt.id,
          patch: { status: "voided", settledAt: this.now() },
        });
      }
    }
    if (agreement.stripePaymentMethodId === keepCard) return;
    await this.options.payments
      .detachCard({ paymentMethodId: agreement.stripePaymentMethodId })
      .catch((error: unknown) => {
        logger.error({ error, organizationId }, "Auto top-up card not detached");
      });
  }

  async #discard({ invoiceId, draft }: { invoiceId: string; draft: boolean }): Promise<void> {
    const { invoices } = this.options;
    try {
      if (draft) await invoices.deleteDraftInvoice({ invoiceId });
      else await invoices.voidInvoice({ invoiceId });
    } catch (error) {
      logger.error({ error, invoiceId }, "Auto top-up invoice not voided");
    }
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
    await this.#mail({
      organizationId: agreement.organizationId,
      email: {
        kind: "limit_reached",
        actionUrl: creditPageUrlOf({
          publicBaseUrl: this.options.publicBaseUrl,
          returnTo: "billing",
        }),
        monthlyLimitUsd: usdOf(agreement.monthlyLimitUsdCents),
        resumesOn: emailDateOf({ at: nextUtcMonthStartOf({ at }) }),
      },
    });
    await this.#alert({
      agreement,
      event: "auto_top_up_limit_reached",
      stripeId: agreement.stripeCustomerId,
    });
  }

  #chargeOf(charge: { chargedAmountMinor: number; chargedCurrency: Currency }): string {
    return moneyOf({ minor: charge.chargedAmountMinor, currency: charge.chargedCurrency });
  }

  async #mail(mail: AutoTopUpMail): Promise<void> {
    try {
      await this.options.mail(mail);
    } catch (error) {
      logger.error({ error, organizationId: mail.organizationId }, "Auto top-up email not sent");
    }
  }

  async #alert({
    agreement,
    event,
    stripeId,
    amount,
    reason,
  }: {
    agreement: AutoTopUpAgreementRecord;
    event: CreditsPaymentAlert["event"];
    stripeId: string;
    amount?: string;
    reason?: string | null;
  }): Promise<void> {
    try {
      await this.options.alerts?.sendSlackCreditsPayment({
        event,
        organizationId: agreement.organizationId,
        amount:
          amount ?? `${usdOf(agreement.amountUsdCents)} (${this.#chargeOf(agreement)} plus tax)`,
        stripeId,
        ...(reason ? { reason } : {}),
      });
    } catch (error) {
      logger.error(
        { error, organizationId: agreement.organizationId },
        "Auto top-up alert not posted",
      );
    }
  }
}

/** "$25.00" or "€21.25": two decimals always, as receipts and the emails say money. */
function moneyOf({ minor, currency }: { minor: number; currency: Currency }): string {
  return new Intl.NumberFormat(currency === "EUR" ? "en-IE" : "en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
  }).format(minor / 100);
}

function usdOf(cents: number): string {
  return moneyOf({ minor: cents, currency: "USD" });
}
