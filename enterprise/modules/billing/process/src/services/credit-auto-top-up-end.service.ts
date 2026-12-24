// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type {
  AutoTopUpEndReason,
  AutoTopUpTurnOffResult,
} from "@langwatch/enterprise-billing-contract";
import { createLogger } from "@langwatch/observability";
import { type Instant, nowInstant } from "@langwatch/time";

import type { StripeInvoicesChannel } from "../channels/stripe-invoices.channel.ts";
import type { StripePaymentsChannel } from "../channels/stripe-payments.channel.ts";
import type {
  AutoTopUpAgreementRecord,
  AutoTopUpAttemptRecord,
  CreditAutoTopUpRepository,
} from "../repositories/credit-auto-top-up.repository.ts";
import type { CreditAutoTopUpNoticeService } from "./credit-auto-top-up-notice.service.ts";

const logger = createLogger("langwatch:billing:creditAutoTopUpEnd");

type CreditAutoTopUpEndOptions = Readonly<{
  agreements: CreditAutoTopUpRepository;
  invoices: Pick<StripeInvoicesChannel, "voidInvoice" | "deleteDraftInvoice" | "getInvoice">;
  payments: Pick<StripePaymentsChannel, "detachCard">;
  notices: CreditAutoTopUpNoticeService;
  now?: () => Instant;
}>;

/**
 * How an auto top-up agreement ends (ADR-253 decisions 8, 10 and 11): by a person, a decline, an
 * unconfirmed payment, a reversal or a replacement. The waiting invoice is voided before the
 * agreement ends, so a void Stripe refuses leaves it open to retry.
 */
export class CreditAutoTopUpEndService {
  private readonly now: () => Instant;

  private constructor(private readonly options: CreditAutoTopUpEndOptions) {
    this.now = options.now ?? nowInstant;
  }

  static create(options: CreditAutoTopUpEndOptions): CreditAutoTopUpEndService {
    return new CreditAutoTopUpEndService(options);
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
      if (agreement) await this.end({ agreement, reason, byUserId: null });
    }
  }

  /** Turned off by a person: voids a waiting invoice, ends it and detaches the card; throws when the void fails. */
  async turnOff({
    organizationId,
    byUserId,
  }: {
    organizationId: string;
    byUserId: string | null;
  }): Promise<AutoTopUpTurnOffResult> {
    const agreements = await this.options.agreements.findAgreements({ organizationId });
    for (const agreement of agreements.filter((each) => each.status !== "ended")) {
      await this.end({ agreement, reason: "turned_off", byUserId });
    }
    return { status: agreements.length === 0 ? "never" : "off" };
  }

  /**
   * Ends an agreement once: its waiting invoice voided first, then the card detached, everyone
   * told. With `pausedBy`, only while that attempt's pause stands. True when it ended now.
   */
  async end({
    agreement,
    reason,
    byUserId,
    failureCode = null,
    pausedBy,
  }: {
    agreement: AutoTopUpAgreementRecord;
    reason: AutoTopUpEndReason;
    byUserId: string | null;
    failureCode?: string | null;
    pausedBy?: string;
  }): Promise<boolean> {
    const { organizationId } = agreement;
    // A void that fails throws here, leaving the agreement open, so the caller can retry.
    await this.#voidWaiting({ agreement });
    const ended = await this.options.agreements.end({
      organizationId,
      agreementId: agreement.id,
      reason,
      at: this.now(),
      byUserId,
      ...(pausedBy ? { pausedBy } : {}),
    });
    if (!ended) return false;
    logger.info({ organizationId, agreementId: agreement.id, reason }, "Auto top-up turned off");
    await this.#voidPausedSince({ agreement });
    await this.#detach({ agreement });
    if (reason === "declined" || reason === "not_chargeable" || reason === "not_confirmed") {
      await this.options.notices.turnedOff({ agreement, reason });
    }
    await this.options.notices.alert({
      agreement,
      event: "auto_top_up_off",
      stripeId: agreement.stripeCustomerId,
      reason: failureCode ?? reason,
    });
    return true;
  }

  /** A replaced agreement, ended already in the write that replaced it: best effort only. */
  async letGoReplaced({
    agreement,
    keep,
  }: {
    agreement: AutoTopUpAgreementRecord;
    keep: { paymentMethodId: string };
  }): Promise<void> {
    await this.#voidWaiting({ agreement }).catch((error: unknown) => {
      logger.error(
        { error, organizationId: agreement.organizationId },
        "Replaced auto top-up's invoice not voided",
      );
    });
    if (agreement.stripePaymentMethodId !== keep.paymentMethodId) await this.#detach({ agreement });
  }

  /** A pause written after the read above ended with it: its invoice is voided too, best effort. */
  async #voidPausedSince({ agreement }: { agreement: AutoTopUpAgreementRecord }): Promise<void> {
    const { organizationId } = agreement;
    // Already ended: a failed read never keeps the card attached or anyone untold.
    const attempts = await this.options.agreements
      .findAttemptsCountingFrom({ organizationId, monthStart: this.now() })
      .catch((error: unknown) => {
        logger.error({ error, organizationId }, "Ended auto top-up's late pauses not read");
        return [];
      });
    const waiting = attempts.filter(
      (each) => each.agreementId === agreement.id && each.status === "needs_confirmation",
    );
    for (const attempt of waiting) {
      await this.voidAttempt({ attempt }).catch((error: unknown) => {
        logger.error({ error, organizationId }, "Ended auto top-up's late invoice not voided");
      });
    }
  }

  /** The invoice an agreement waits on for the cardholder, voided; throws when Stripe refuses. */
  async #voidWaiting({ agreement }: { agreement: AutoTopUpAgreementRecord }): Promise<void> {
    const { organizationId, inFlightAttemptId } = agreement;
    if (!inFlightAttemptId) return;
    const [attempt] = await this.options.agreements.findAttempt({
      organizationId,
      id: inFlightAttemptId,
    });
    if (attempt?.status !== "needs_confirmation") return;
    await this.voidAttempt({ attempt });
  }

  /** An attempt's open invoice voided, then the attempt; a void Stripe refuses throws. */
  async voidAttempt({ attempt }: { attempt: AutoTopUpAttemptRecord }): Promise<void> {
    const { stripeInvoiceId: invoiceId } = attempt;
    if (!invoiceId) return;
    await this.discard({ invoiceId, draft: false }).catch(async (error: unknown) => {
      // Voided by a try whose attempt write failed: Stripe refuses a second void, so read it.
      const status = await this.options.invoices.getInvoice({ invoiceId }).then(
        (invoice) => invoice.status,
        () => "unread",
      );
      if (status !== "void") throw error;
    });
    await this.options.agreements.updateAttempt({
      organizationId: attempt.organizationId,
      id: attempt.id,
      patch: { status: "voided", settledAt: this.now() },
    });
  }

  async #detach({ agreement }: { agreement: AutoTopUpAgreementRecord }): Promise<void> {
    await this.options.payments
      .detachCard({ paymentMethodId: agreement.stripePaymentMethodId })
      .catch((error: unknown) => {
        logger.error(
          { error, organizationId: agreement.organizationId },
          "Auto top-up card not detached",
        );
      });
  }

  async discard({ invoiceId, draft }: { invoiceId: string; draft: boolean }): Promise<void> {
    if (draft) await this.options.invoices.deleteDraftInvoice({ invoiceId });
    else await this.options.invoices.voidInvoice({ invoiceId });
  }
}
