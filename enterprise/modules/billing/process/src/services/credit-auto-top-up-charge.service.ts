// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { createLogger } from "@langwatch/observability";
import { type Instant, nowInstant } from "@langwatch/time";

import type {
  AutoTopUpChargeResult,
  StripeInvoicesChannel,
} from "../channels/stripe-invoices.channel.ts";
import type {
  AutoTopUpAgreementRecord,
  AutoTopUpAttemptRecord,
  CreditAutoTopUpRepository,
} from "../repositories/credit-auto-top-up.repository.ts";
import {
  AUTO_TOP_UP_LINE_NAME,
  autoTopUpInvoiceMetadataOf,
  declineReasonOf,
} from "../rules/credit-auto-top-up.rules.ts";
import type { CreditAutoTopUpEndService } from "./credit-auto-top-up-end.service.ts";
import type { CreditAutoTopUpNoticeService } from "./credit-auto-top-up-notice.service.ts";
import type { CreditAutoTopUpSettleService } from "./credit-auto-top-up-settle.service.ts";

const logger = createLogger("langwatch:billing:creditAutoTopUpCharge");

/** Stripe keeps an idempotency key 24 hours: past this, a replay could charge twice (decision 9). */
const REPLAY_WINDOW_MS = 23 * 60 * 60 * 1000;
/** Marks an attempt held past the replay window, so ops are told once. */
const UNANSWERED = "no_answer";

type CreditAutoTopUpChargeOptions = Readonly<{
  agreements: CreditAutoTopUpRepository;
  released: (input: { organizationId: string }) => Promise<boolean>;
  invoices: Pick<StripeInvoicesChannel, "chargeAutoTopUp">;
  settles: CreditAutoTopUpSettleService;
  ends: CreditAutoTopUpEndService;
  notices: CreditAutoTopUpNoticeService;
  now?: () => Instant;
}>;

/**
 * One auto top-up attempt's charge and what its answer does (ADR-253 decisions 8 and 9): paid is
 * recorded, needs the cardholder pauses, declined ends. Every Stripe call carries the attempt's
 * id as its idempotency key, and none is sent again past Stripe's replay window.
 */
export class CreditAutoTopUpChargeService {
  private readonly now: () => Instant;

  private constructor(private readonly options: CreditAutoTopUpChargeOptions) {
    this.now = options.now ?? nowInstant;
  }

  static create(options: CreditAutoTopUpChargeOptions): CreditAutoTopUpChargeService {
    return new CreditAutoTopUpChargeService(options);
  }

  async driveInFlight({
    agreement,
    attemptId,
  }: {
    agreement: AutoTopUpAgreementRecord;
    attemptId: string;
  }): Promise<void> {
    const { organizationId } = agreement;
    const [attempt] = await this.options.agreements.findAttempt({ organizationId, id: attemptId });
    // Claimed and never sent, its balance check unfinished: withdrawn, and a later check decides.
    if (attempt?.status === "claimed") return this.withdraw({ agreement, attempt });
    if (attempt?.status === "charging") {
      const age = this.now().since(attempt.startedAt).total("milliseconds");
      if (age >= REPLAY_WINDOW_MS) return this.#holdUnanswered({ agreement, attempt });
      // The sweep drives without a spend's check, so the flag is asked here too (decision 14).
      const released = await this.options.released({ organizationId });
      if (released) await this.#send({ agreement, attempt });
      return;
    }
    // A decline whose turn-off failed: finish it, never free the slot for the declined card.
    if (attempt?.status === "declined") {
      const { failureCode } = attempt;
      const reason = declineReasonOf({ failureCode });
      await this.options.ends.end({ agreement, reason, byUserId: null, failureCode });
      return;
    }
    // Paid with its slot still held: settle again, so a reversal still ends it before the slot frees.
    if (attempt?.status === "paid" && attempt.stripeInvoiceId) {
      const invoiceId = attempt.stripeInvoiceId;
      await this.options.settles.recordPaid({
        agreement,
        attempt,
        invoiceId,
        paymentIntentId: null,
      });
      return;
    }
    // Voided, or a claim with no attempt row: free the slot for the next need.
    if (attempt?.status !== "needs_confirmation") {
      await this.options.agreements.releaseClaim({
        organizationId,
        agreementId: agreement.id,
        attemptId,
      });
    }
  }

  /** Another agreement's charge still unanswered past the replay window: ops are told once. */
  async holdIfUnanswered({
    agreement,
    attempt,
  }: {
    agreement: AutoTopUpAgreementRecord;
    attempt: AutoTopUpAttemptRecord;
  }): Promise<void> {
    const age = this.now().since(attempt.startedAt).total("milliseconds");
    if (age >= REPLAY_WINDOW_MS) await this.#holdUnanswered({ agreement, attempt });
  }

  /** A claim a racing check made needless: withdrawn before any charge, the slot freed. */
  async withdraw({
    agreement,
    attempt,
  }: {
    agreement: AutoTopUpAgreementRecord;
    attempt: AutoTopUpAttemptRecord;
  }): Promise<void> {
    // Only while still claimed: a stale withdrawal never frees a request that may reach Stripe.
    await this.options.agreements.withdrawClaim({
      organizationId: agreement.organizationId,
      agreementId: agreement.id,
      attemptId: attempt.id,
      at: this.now(),
    });
  }

  /** Unanswered past the replay window: never sent again, the slot held so nothing else charges. */
  async #holdUnanswered({
    agreement,
    attempt,
  }: {
    agreement: AutoTopUpAgreementRecord;
    attempt: AutoTopUpAttemptRecord;
  }): Promise<void> {
    if (attempt.failureCode === UNANSWERED) return;
    const { organizationId } = agreement;
    await this.options.agreements.updateAttempt({
      organizationId,
      id: attempt.id,
      patch: { failureCode: UNANSWERED },
    });
    logger.error({ organizationId, attemptId: attempt.id }, "Auto top-up charge never answered");
    await this.options.notices.alert({
      agreement,
      event: "auto_top_up_unanswered",
      stripeId: agreement.stripeCustomerId,
      reason: attempt.id,
    });
  }

  /**
   * Starts a claimed attempt and sends its payment request; false, withdrawn and unsent, when a
   * turn-off or replacement took the slot first or another charge is still unanswered.
   */
  async charge({
    agreement,
    attempt,
  }: {
    agreement: AutoTopUpAgreementRecord;
    attempt: AutoTopUpAttemptRecord;
  }): Promise<boolean> {
    const { organizationId } = agreement;
    const ids = { organizationId, agreementId: agreement.id, attemptId: attempt.id };
    const started = await this.options.agreements.startAttempt(ids);
    if (started !== "started") {
      logger.warn({ ...ids, started }, "Auto top-up claim not started; withdrawn");
      await this.withdraw({ agreement, attempt });
      return false;
    }
    await this.#send({ agreement, attempt });
    return true;
  }

  /** The payment request with the attempt's keys: a second send replays the first at Stripe. */
  async #send({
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
    await this.options.agreements.updateAttempt({
      organizationId,
      id: attempt.id,
      patch: { stripeInvoiceId: charge.invoiceId, confirmUrl: charge.confirmUrl },
    });
    if (charge.outcome === "paid") await this.#paid({ agreement, attempt, charge });
    else if (charge.outcome === "needs_confirmation") {
      await this.#needsConfirmation({ agreement, attempt, charge });
    } else await this.#declined({ agreement, attempt, charge });
  }

  async #paid({
    agreement,
    attempt,
    charge,
  }: {
    agreement: AutoTopUpAgreementRecord;
    attempt: AutoTopUpAttemptRecord;
    charge: AutoTopUpChargeResult;
  }): Promise<void> {
    const { invoiceId, paymentIntentId } = charge;
    await this.options.settles.recordPaid({ agreement, attempt, invoiceId, paymentIntentId });
    await this.options.notices.alert({
      agreement,
      event: "auto_top_up_charged",
      stripeId: charge.invoiceId,
      amount: this.options.notices.chargedWithTax({ attempt, taxMinor: charge.taxMinor }),
    });
  }

  async #needsConfirmation({
    agreement,
    attempt,
    charge,
  }: {
    agreement: AutoTopUpAgreementRecord;
    attempt: AutoTopUpAttemptRecord;
    charge: AutoTopUpChargeResult;
  }): Promise<void> {
    const { organizationId } = agreement;
    const paused = await this.options.agreements.pauseForConfirmation({
      organizationId,
      agreementId: agreement.id,
      attemptId: attempt.id,
      failureCode: charge.failureCode,
      at: this.now(),
    });
    if (!paused) {
      // Paid meanwhile, or paused by a twin drive: nothing to undo. Otherwise it was turned off.
      const [stored] = await this.options.agreements.findAttempt({
        organizationId,
        id: attempt.id,
      });
      if (stored?.status === "paid" || stored?.status === "needs_confirmation") return;
      await this.options.ends.voidAttempt({
        attempt: { ...attempt, stripeInvoiceId: charge.invoiceId },
      });
      return;
    }
    await this.mailConfirm({ agreement, attempt: { ...attempt, confirmUrl: charge.confirmUrl } });
    await this.options.notices.alert({
      agreement,
      event: "auto_top_up_needs_confirmation",
      stripeId: charge.invoiceId,
      reason: charge.failureCode,
    });
  }

  /** A pause's pay link mailed; unsent, it stays pending and the sweep sends it again. */
  async mailConfirm({
    agreement,
    attempt,
  }: {
    agreement: AutoTopUpAgreementRecord;
    attempt: AutoTopUpAttemptRecord;
  }): Promise<void> {
    if (!attempt.confirmUrl) return;
    const at = agreement.pausedAt ?? this.now();
    const sent = await this.options.notices.confirmPayment({
      attempt,
      confirmUrl: attempt.confirmUrl,
      at,
    });
    if (!sent) return;
    await this.options.agreements.confirmMailSent({
      organizationId: agreement.organizationId,
      agreementId: agreement.id,
      attemptId: attempt.id,
    });
  }

  /** Declined, short of funds, or not chargeable as agreed: never retried (decision 8). */
  async #declined({
    agreement,
    attempt,
    charge,
  }: {
    agreement: AutoTopUpAgreementRecord;
    attempt: AutoTopUpAttemptRecord;
    charge: AutoTopUpChargeResult;
  }): Promise<void> {
    await this.options.ends
      .discard({ invoiceId: charge.invoiceId, draft: charge.outcome === "not_taxable" })
      .catch((error: unknown) => {
        // A declined invoice left open can only be paid by the cardholder; it is never retried.
        logger.error({ error, invoiceId: charge.invoiceId }, "Declined top-up invoice not voided");
      });
    await this.options.agreements.updateAttempt({
      organizationId: agreement.organizationId,
      id: attempt.id,
      patch: { status: "declined", failureCode: charge.failureCode, settledAt: this.now() },
    });
    await this.options.ends.end({
      agreement,
      reason: declineReasonOf({ failureCode: charge.failureCode }),
      byUserId: null,
      failureCode: charge.failureCode,
    });
  }
}
