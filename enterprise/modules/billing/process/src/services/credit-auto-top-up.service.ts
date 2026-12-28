// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * Auto top-up of prepaid credits (ADR-253): records the agreement a paid checkout made, charges
 * the saved card the same amount plus tax when billable spend leaves the balance under the
 * threshold, and never retries a failed charge. Spec: specs/credits-auto-top-up.feature.
 */
import {
  AUTO_TOP_UP_TERMS_VERSION,
  type AutoTopUpTurnOffResult,
  type AutoTopUpView,
  autoTopUpTermsOf,
  type Currency,
} from "@langwatch/enterprise-billing-contract";
import { createLogger } from "@langwatch/observability";
import { type Instant, nowInstant } from "@langwatch/time";

import type { StripeInvoicesChannel } from "../channels/stripe-invoices.channel.ts";
import type { StripePaymentsChannel } from "../channels/stripe-payments.channel.ts";
import type { CreditAutoTopUpRepository } from "../repositories/credit-auto-top-up.repository.ts";
import {
  autoTopUpInvoiceOf,
  autoTopUpViewOf,
  type PurchaseReversal,
  utcMonthStartOf,
} from "../rules/credit-auto-top-up.rules.ts";
import type { CreditCheckoutMetadata } from "../rules/credit-checkout.rules.ts";
import type { NotificationService } from "./billing-usage-notice.service.ts";
import { CreditAutoTopUpChargeService } from "./credit-auto-top-up-charge.service.ts";
import { CreditAutoTopUpCheckService } from "./credit-auto-top-up-check.service.ts";
import { CreditAutoTopUpEndService } from "./credit-auto-top-up-end.service.ts";
import {
  type AutoTopUpMail,
  CreditAutoTopUpNoticeService,
} from "./credit-auto-top-up-notice.service.ts";
import { CreditAutoTopUpSettleService } from "./credit-auto-top-up-settle.service.ts";
import { CreditAutoTopUpSweepService } from "./credit-auto-top-up-sweep.service.ts";

const logger = createLogger("langwatch:billing:creditAutoTopUp");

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

/** What recording found: a reversal already there turns it off; when the stored purchase landed. */
export type AutoTopUpRecorded = Readonly<{ reversal: PurchaseReversal; purchasedAt: Instant }>;

type CreditAutoTopUpOptions = Readonly<{
  agreements: CreditAutoTopUpRepository;
  /** The release flag; off, nothing is charged and agreements wait. */
  released: (input: { organizationId: string }) => Promise<boolean>;
  /** The balance now; null when it could not be read, which never charges. */
  balance: (input: { organizationId: string }) => Promise<{ balanceNanoUsd: number | null }>;
  invoices: Pick<
    StripeInvoicesChannel,
    "chargeAutoTopUp" | "voidInvoice" | "deleteDraftInvoice" | "getInvoice" | "findPaymentIntentOf"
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

  private constructor(
    private readonly options: CreditAutoTopUpOptions,
    private readonly parts: Readonly<{
      notices: CreditAutoTopUpNoticeService;
      ends: CreditAutoTopUpEndService;
      settles: CreditAutoTopUpSettleService;
      charges: CreditAutoTopUpChargeService;
      checks: CreditAutoTopUpCheckService;
      sweeps: CreditAutoTopUpSweepService;
    }>,
  ) {
    this.now = options.now ?? nowInstant;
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
    const settles = CreditAutoTopUpSettleService.create({
      agreements,
      recordTopUp: options.recordTopUp,
      ends,
    });
    const charges = CreditAutoTopUpChargeService.create({
      agreements,
      released: options.released,
      invoices: options.invoices,
      settles,
      ends,
      notices,
      ...clock,
    });
    const checks = CreditAutoTopUpCheckService.create({
      agreements,
      released: options.released,
      balance: options.balance,
      charges,
      notices,
      ...clock,
    });
    const sweeps = CreditAutoTopUpSweepService.create({ agreements, charges, ends, ...clock });
    return new CreditAutoTopUpService(options, { notices, ends, settles, charges, checks, sweeps });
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
    agreedAt,
    shownTerms,
  }: {
    checkout: CreditCheckoutMetadata;
    checkoutSessionId: string;
    paymentIntentId: string | null;
    customerId: string | null;
    /** Stripe's time for the paid checkout, so a late delivery never replaces newer consent. */
    agreedAt: Instant;
    /** The terms the checkout showed above Pay, as Stripe kept them. */
    shownTerms: string | null;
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
    const termsVersion = checkout.autoTopUpTermsVersion ?? AUTO_TOP_UP_TERMS_VERSION;
    // The wording shown is the record; rendered again only while it is still today's version.
    const termsText =
      shownTerms ??
      (termsVersion === AUTO_TOP_UP_TERMS_VERSION
        ? autoTopUpTermsOf({
            amountUsd: checkout.amountUsdCents / 100,
            thresholdUsd: threshold / 100,
            monthlyLimitUsd: limit / 100,
            chargedCurrency: checkout.chargedCurrency,
            chargedAmountMinor: checkout.chargedAmountMinor,
          })
        : null);
    if (termsText === null) {
      logger.error({ organizationId, checkoutSessionId }, "Auto top-up terms shown are unknown");
      return;
    }
    const recording = await this.options.agreements.recordAgreement({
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
      termsVersion,
      termsText,
      agreedByUserId: checkout.purchasedByUserId ?? null,
      agreedAt,
      stripeCheckoutSessionId: checkoutSessionId,
    });
    const { agreement, recorded, replaced, superseded } = recording;
    if (!recorded) return;
    if (superseded) {
      logger.warn(
        { organizationId, agreementId: agreement.id },
        "Older auto top-up checkout kept off",
      );
      await this.parts.ends.letGoReplaced({
        agreement,
        keep: { paymentMethodId: superseded.stripePaymentMethodId },
      });
      return;
    }
    logger.info({ organizationId, agreementId: agreement.id }, "Auto top-up turned on");
    for (const old of replaced) await this.parts.ends.letGoReplaced({ agreement: old, keep: card });
    await this.parts.notices.alert({
      agreement,
      event: "auto_top_up_on",
      stripeId: checkoutSessionId,
    });
  }

  /** After billable spend: charge once when the balance is under the threshold and limits allow. */
  check(input: { organizationId: string }): Promise<void> {
    return this.parts.checks.check(input);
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
    // A newer webhook version leaves the intent out: read it, as a refund finds the purchase by it.
    const intentId =
      paymentIntentId ??
      (await this.options.invoices.findPaymentIntentOf({ invoiceId }))[0] ??
      null;
    const { reversal, purchasedAt } = await this.options.recordTopUp({
      eventId,
      organizationId,
      amountUsdCents: reading.invoice.amountUsdCents,
      chargedAmountMinor: reading.invoice.chargedAmountMinor,
      chargedCurrency: reading.invoice.chargedCurrency,
      stripeInvoiceId: invoiceId,
      stripePaymentIntentId: intentId,
    });
    await this.parts.settles.settled({
      organizationId,
      agreementId,
      attemptId,
      invoiceId,
      reversal,
      purchasedAt,
    });
    return "handled";
  }

  /** A purchase charged back or refunded: an auto top-up's, or the one that turned it on, ends it. */
  async purchaseReversed(input: {
    purchases: readonly { organizationId: string; stripeCheckoutSessionId: string }[];
    reason: Exclude<PurchaseReversal, "none">;
  }): Promise<void> {
    await this.parts.ends.purchaseReversed(input);
  }

  /** Turned off by a person: voids a waiting invoice, ends it and detaches the card. */
  async turnOff(input: {
    organizationId: string;
    byUserId: string | null;
  }): Promise<AutoTopUpTurnOffResult> {
    return this.parts.ends.turnOff(input);
  }

  /** Every quarter hour: void what waited 7 days, mail an unsent pay link, drive what Stripe never answered. */
  sweep(): Promise<{ voided: number; driven: number; mailed: number; failed: number }> {
    return this.parts.sweeps.sweep();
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
    const { agreements, attempts } = await this.options.agreements.findOverview({
      organizationId,
      monthStart: utcMonthStartOf({ at }),
    });
    return autoTopUpViewOf({ offered, agreements, attempts, at });
  }
}
