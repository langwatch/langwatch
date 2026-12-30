// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type {
  AutoTopUpAgreementRecord,
  AutoTopUpAttemptRecord,
  CreditAutoTopUpRepository,
} from "../repositories/credit-auto-top-up.repository.ts";
import type { CreditAutoTopUpEndService } from "./credit-auto-top-up-end.service.ts";
import type { AutoTopUpRecorded, AutoTopUpRecordInput } from "./credit-auto-top-up.service.ts";

type CreditAutoTopUpSettleOptions = Readonly<{
  agreements: CreditAutoTopUpRepository;
  /** Records the paid top-up as a purchase, once per invoice. */
  recordTopUp: (input: AutoTopUpRecordInput) => Promise<AutoTopUpRecorded>;
  ends: CreditAutoTopUpEndService;
}>;

/** A paid top-up (ADR-253 decision 12): the purchase once, then the attempt paid and the slot freed. */
export class CreditAutoTopUpSettleService {
  private constructor(private readonly options: CreditAutoTopUpSettleOptions) {}

  static create(options: CreditAutoTopUpSettleOptions): CreditAutoTopUpSettleService {
    return new CreditAutoTopUpSettleService(options);
  }

  /** Records the purchase, once per invoice: a replay answers the stored one and where it stands. */
  async recordPaid({
    agreement,
    attempt,
    invoiceId,
    paymentIntentId,
  }: {
    agreement: AutoTopUpAgreementRecord;
    attempt: AutoTopUpAttemptRecord;
    invoiceId: string;
    paymentIntentId: string | null;
  }): Promise<void> {
    const { organizationId } = agreement;
    const { reversal, purchasedAt } = await this.options.recordTopUp({
      eventId: `auto_top_up:${attempt.id}`,
      organizationId,
      amountUsdCents: attempt.amountUsdCents,
      chargedAmountMinor: attempt.chargedAmountMinor,
      chargedCurrency: attempt.chargedCurrency,
      stripeInvoiceId: invoiceId,
      stripePaymentIntentId: paymentIntentId,
    });
    const ids = { organizationId, agreementId: agreement.id, attemptId: attempt.id, invoiceId };
    await this.settled({ ...ids, reversal, purchasedAt });
  }

  /** The top-up is recorded: the attempt is paid, its own pause lifts, the slot frees. */
  async settled({
    organizationId,
    agreementId,
    attemptId,
    invoiceId,
    reversal,
    purchasedAt,
  }: {
    organizationId: string;
    agreementId: string;
    attemptId: string;
    invoiceId: string;
    reversal: AutoTopUpRecorded["reversal"];
    purchasedAt: AutoTopUpRecorded["purchasedAt"];
  }): Promise<void> {
    const { agreements } = this.options;
    const [stored] = await agreements.findAttempt({ organizationId, id: attemptId });
    // Settled at the stored purchase's time: every writer, replays too, counts the same month.
    if (stored?.status !== "paid") {
      await agreements.updateAttempt({
        organizationId,
        id: attemptId,
        patch: { status: "paid", stripeInvoiceId: invoiceId, settledAt: purchasedAt },
      });
    }
    // Reversed already: it ends while the slot is held, so a failed end blocks the next charge.
    if (reversal !== "none") {
      const purchases = [{ organizationId, stripeCheckoutSessionId: invoiceId }];
      await this.options.ends.purchaseReversed({ purchases, reason: reversal });
      return;
    }
    // Paid on its page: on again, but only from the pause this attempt made.
    await agreements.resume({ organizationId, agreementId, attemptId });
    await agreements.releaseClaim({ organizationId, agreementId, attemptId });
  }
}
