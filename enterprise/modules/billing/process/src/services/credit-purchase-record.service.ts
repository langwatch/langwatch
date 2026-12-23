// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { createLogger } from "@langwatch/observability";
import { type Instant, nowInstant } from "@langwatch/time";

import type {
  BillingPaymentStanding,
  StripePaymentsChannel,
} from "../channels/stripe-payments.channel.ts";
import type {
  CreditPurchaseRecord,
  CreditPurchaseRepository,
} from "../repositories/credit-purchase.repository.ts";
import { firstReversalOf } from "../rules/credit-auto-top-up.rules.ts";
import { creditAlertAmountOf, creditExpiryOf } from "../rules/credit-checkout.rules.ts";
import { creditStandingOf, disputeOutcomeOf } from "../rules/credit-dispute.rules.ts";
import type { BillingLifecycleAnnouncerService } from "./billing-lifecycle-announcer.service.ts";
import type { CreditsPaymentAlert, NotificationService } from "./billing-usage-notice.service.ts";
import type { AutoTopUpRecorded } from "./credit-auto-top-up.service.ts";

const logger = createLogger("langwatch:billing:creditPurchaseRecord");

/** The fields a purchase is recorded from, whether a checkout or a top-up invoice paid it. */
export type PaidPurchase = Readonly<{
  eventId: string;
  organizationId: string;
  amountUsdCents: number;
  chargedAmountMinor: number;
  chargedCurrency: CreditPurchaseRecord["chargedCurrency"];
  /** The checkout session, or a top-up's invoice: one purchase per key. */
  key: string;
  paymentIntentId: string | null;
  invoiceId: string | null;
  purchasedByUserId: string | null;
}>;

type CreditPurchaseRecordOptions = Readonly<{
  purchases: Pick<
    CreditPurchaseRepository,
    "recordPaid" | "markDisputes" | "markRefunded" | "findByPaymentIntent"
  >;
  payments: Pick<StripePaymentsChannel, "getPaymentStanding">;
  alerts?: Pick<NotificationService, "sendSlackCreditsPayment">;
  announcer?: Pick<BillingLifecycleAnnouncerService, "creditsPurchased">;
  now?: () => Instant;
}>;

/** The event a reconcile reads Stripe for, and the purchases whose win the previous release announced. */
type Reconciling = Readonly<{ stripeDisputeId: string; announcedWins: ReadonlySet<string> }>;

/**
 * One alert per dispute of the purchase stamped at `at`: a win, or a chargeback still open. A win of
 * no length found while reconciling is history ops already heard of: another dispute's, or any on a
 * purchase the previous release recorded won with no dispute rows (#10838).
 */
function disputeAlertsOf({
  purchase,
  at,
  reconciling,
}: {
  purchase: CreditPurchaseRecord;
  at: Instant;
  reconciling?: Reconciling;
}): CreditsPaymentAlert["event"][] {
  const atMs = at.epochMilliseconds;
  return purchase.disputes.flatMap(({ stripeDisputeId, disputedAt, keptAt }) => {
    const history =
      reconciling !== undefined &&
      (stripeDisputeId !== reconciling.stripeDisputeId ||
        reconciling.announcedWins.has(purchase.id)) &&
      disputedAt.epochMilliseconds === atMs;
    if (keptAt?.epochMilliseconds === atMs) return history ? [] : ["dispute_won" as const];
    return keptAt === null && disputedAt.epochMilliseconds === atMs
      ? ["dispute_opened" as const]
      : [];
  });
}

/** A win the previous release recorded and announced on the purchase alone, with no dispute rows. */
const winAnnouncedBefore = ({ keptAt, disputes }: CreditPurchaseRecord): boolean =>
  keptAt !== null && disputes.length === 0;

/** Any purchase ever disputed reads Stripe: the previous release may have dropped or won one (ADR-250 d18). */
const disputesNeedStripe = ({ disputedAt }: CreditPurchaseRecord): boolean => disputedAt !== null;

/**
 * Records a paid credits purchase once (ADR-250), whether a checkout or an auto top-up paid it,
 * with Stripe's word on its standing: a refund or chargeback that came first is stamped with it,
 * and the answer says so, so nothing turns auto top-up on from a reversed payment.
 */
export class CreditPurchaseRecordService {
  private readonly now: () => Instant;

  private constructor(private readonly options: CreditPurchaseRecordOptions) {
    this.now = options.now ?? nowInstant;
  }

  static create(options: CreditPurchaseRecordOptions): CreditPurchaseRecordService {
    return new CreditPurchaseRecordService(options);
  }

  /** Records a paid purchase once, after reading the payment's standing at Stripe. */
  async record({
    eventId,
    organizationId,
    amountUsdCents,
    chargedAmountMinor,
    chargedCurrency,
    key,
    paymentIntentId,
    invoiceId,
    purchasedByUserId,
  }: PaidPurchase): Promise<AutoTopUpRecorded> {
    // Read before recording: a refund or chargeback Stripe already reports is never spendable.
    const standing = paymentIntentId
      ? await this.options.payments.getPaymentStanding({ paymentIntentId })
      : null;
    const purchasedAt = this.now();
    // Written with the row; one landing during the write is stamped by the read after it.
    const initial = standing ? { standing: creditStandingOf({ standing, at: purchasedAt }) } : {};
    const { purchase, recorded } = await this.options.purchases.recordPaid({
      ...initial,
      organizationId,
      amountUsdCents,
      chargedAmountMinor,
      chargedCurrency,
      stripeCheckoutSessionId: key,
      stripePaymentIntentId: paymentIntentId,
      stripeInvoiceId: invoiceId,
      purchasedByUserId,
      purchasedAt,
      expiresAt: creditExpiryOf({ purchasedAt }),
    });
    logger.info(
      { eventId, organizationId: purchase.organizationId, purchaseId: purchase.id, recorded },
      recorded ? "Credits purchase recorded" : "Credits purchase already recorded",
    );
    if (recorded) {
      await this.#alert({
        event: "purchase_recorded",
        organizationId: purchase.organizationId,
        amount: creditAlertAmountOf(purchase),
        stripeId: purchase.stripePaymentIntentId ?? key,
      });
      await this.#alertStanding({ eventId, purchase });
    }
    // A new row reads again: a reversal that found no row meanwhile is here. A replay's row
    // existed before its one read, so anything after that read finds the row itself.
    if (purchase.stripePaymentIntentId) {
      await this.#stampStanding({
        eventId,
        stripePaymentIntentId: purchase.stripePaymentIntentId,
        standing:
          recorded || !standing
            ? await this.options.payments.getPaymentStanding({
                paymentIntentId: purchase.stripePaymentIntentId,
              })
            : standing,
      });
    }
    // Restated on a replay from the stored row, so a fact lost before is sent again, as one.
    await this.options.announcer?.creditsPurchased({
      organizationId: purchase.organizationId,
      purchaseId: purchase.id,
      purchasedAt: purchase.purchasedAt,
      amountUsdCents: purchase.amountUsdCents,
      chargedAmountMinor: purchase.chargedAmountMinor,
      chargedCurrency: purchase.chargedCurrency,
      purchasedByUserId: purchase.purchasedByUserId,
    });
    return { reversal: await this.#reversalOf({ purchase }), purchasedAt: purchase.purchasedAt };
  }

  /**
   * A purchase ever disputed may hold a dispute the previous release dropped or won: reads every
   * dispute on the payment at Stripe and stamps each at our clock now (ADR-250 decision 18).
   * A failed read throws, so the webhook answers an error and Stripe delivers again.
   */
  async reconcileDisputes({
    eventId,
    stripePaymentIntentId,
    stripeDisputeId,
  }: {
    eventId: string;
    stripePaymentIntentId: string;
    /** The dispute the event is about. */
    stripeDisputeId: string;
  }): Promise<void> {
    const stored = await this.options.purchases.findByPaymentIntent({ stripePaymentIntentId });
    if (!stored.some(disputesNeedStripe)) return;
    await this.#stampStanding({
      eventId,
      stripePaymentIntentId,
      reconciling: {
        stripeDisputeId,
        announcedWins: new Set(stored.filter(winAnnouncedBefore).map(({ id }) => id)),
      },
      standing: await this.options.payments.getPaymentStanding({
        paymentIntentId: stripePaymentIntentId,
      }),
    });
  }

  /** Where the stored purchase stands now, after every stamp: refunded and charged back reverse it. */
  async #reversalOf({
    purchase,
  }: {
    purchase: CreditPurchaseRecord;
  }): Promise<AutoTopUpRecorded["reversal"]> {
    const { stripePaymentIntentId } = purchase;
    const stored = stripePaymentIntentId
      ? await this.options.purchases.findByPaymentIntent({ stripePaymentIntentId })
      : [];
    // The first stamp wins: refunded then charged back still ends auto top-up as refunded.
    const { state, refundedAt, disputedAt } =
      stored.find((each) => each.id === purchase.id) ?? purchase;
    return firstReversalOf({ state, refundedAt, disputedAt });
  }

  /** A purchase recorded already refunded or charged back: ops hear of each, as a stamp would say. */
  async #alertStanding({
    eventId,
    purchase,
  }: {
    eventId: string;
    purchase: CreditPurchaseRecord;
  }): Promise<void> {
    const events = [
      ...disputeAlertsOf({ purchase, at: purchase.purchasedAt }),
      ...(purchase.refundedAt ? ["refunded" as const] : []),
    ];
    for (const event of events) {
      logger.warn(
        { eventId, organizationId: purchase.organizationId },
        `Credits purchase ${purchase.id} was already ${purchase.state} at Stripe when recorded`,
      );
      await this.#alertEach({ purchases: [purchase], event });
    }
  }

  /**
   * What Stripe reports once the purchase is written, stamped at our clock: a reversal that landed
   * during the write, or one after a first delivery. Every dispute is written in one go, so a
   * failure part way leaves none (ADR-250 decisions 16 and 18).
   */
  async #stampStanding({
    eventId,
    stripePaymentIntentId,
    standing,
    reconciling,
  }: {
    eventId: string;
    stripePaymentIntentId: string;
    standing: BillingPaymentStanding;
    reconciling?: Reconciling;
  }): Promise<void> {
    const at = this.now();
    const disputes = standing.disputes.flatMap(({ id, status }) => {
      const outcome = disputeOutcomeOf(status);
      return outcome === "none" ? [] : [{ stripeDisputeId: id, won: outcome === "won" }];
    });
    const disputed =
      disputes.length > 0
        ? await this.options.purchases.markDisputes({ stripePaymentIntentId, disputes, at })
        : [];
    for (const purchase of disputed) {
      for (const event of disputeAlertsOf({ purchase, at, reconciling })) {
        await this.#alertEach({ purchases: [purchase], event });
      }
    }
    const refunded = standing.refunded
      ? await this.options.purchases.markRefunded({ stripePaymentIntentId, at })
      : [];
    for (const purchase of [...disputed, ...refunded]) {
      logger.warn(
        { eventId, organizationId: purchase.organizationId },
        `Credits purchase ${purchase.id} is ${purchase.state} as Stripe reports it`,
      );
    }
    await this.#alertEach({ purchases: refunded, event: "refunded" });
  }

  async #alertEach({
    purchases,
    event,
    reason,
  }: {
    purchases: readonly CreditPurchaseRecord[];
    event: CreditsPaymentAlert["event"];
    reason?: string | null;
  }): Promise<void> {
    for (const purchase of purchases) {
      await this.#alert({
        event,
        organizationId: purchase.organizationId,
        amount: creditAlertAmountOf(purchase),
        stripeId: purchase.stripePaymentIntentId ?? purchase.stripeCheckoutSessionId,
        ...(reason ? { reason } : {}),
      });
    }
  }

  async #alert(alert: CreditsPaymentAlert): Promise<void> {
    try {
      await this.options.alerts?.sendSlackCreditsPayment(alert);
    } catch (error) {
      logger.error({ error, organizationId: alert.organizationId }, "Credits alert not posted");
    }
  }
}
