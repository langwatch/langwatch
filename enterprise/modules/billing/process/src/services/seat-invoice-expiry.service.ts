// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type { StripeInvoicesChannel } from "../channels/stripe-invoices.channel.ts";
import { isStaleSeatInvoice } from "../rules/seat-invoice.rules.ts";

const logger = createLogger("langwatch:billing:seatInvoiceExpiry");

/** What one expiry pass did. */
export type SeatInvoiceExpiryOutcome = { voided: number; failed: number };

/**
 * Voids every seat invoice left unpaid past its lifetime, 23 hours or its period's end
 * (specs/licensing/role-change-seat.feature), so a late payment never buys a seat nobody waits on.
 * One paid meanwhile is refused by the provider and left as it is: its paid callback settles it.
 */
export class SeatInvoiceExpiryService {
  private constructor(
    private readonly dependencies: {
      stripeInvoices: Pick<StripeInvoicesChannel, "findAllOpenSeatInvoices" | "voidInvoice">;
      now: () => number;
    },
  ) {}

  static create({
    stripeInvoices,
    now = () => Math.floor(nowInstant().epochMilliseconds / 1000),
  }: {
    stripeInvoices: Pick<StripeInvoicesChannel, "findAllOpenSeatInvoices" | "voidInvoice">;
    /** Epoch seconds. */
    now?: () => number;
  }): SeatInvoiceExpiryService {
    return new SeatInvoiceExpiryService({ stripeInvoices, now });
  }

  /** One pass over every lapsed seat invoice; one refusal never stops the next. */
  async voidLapsed(): Promise<SeatInvoiceExpiryOutcome> {
    const { stripeInvoices, now } = this.dependencies;
    const at = now();
    const outcome: SeatInvoiceExpiryOutcome = { voided: 0, failed: 0 };
    const open = await stripeInvoices.findAllOpenSeatInvoices();
    const lapsed = open.filter(
      ({ created, seatPurchase }) =>
        seatPurchase !== null &&
        isStaleSeatInvoice({ created, periodEnd: seatPurchase.periodEnd, now: at }),
    );
    for (const invoice of lapsed) {
      try {
        await stripeInvoices.voidInvoice({ invoiceId: invoice.id });
        outcome.voided += 1;
      } catch (error) {
        outcome.failed += 1;
        logger.warn(
          { error, invoiceId: invoice.id, customerId: invoice.customerId },
          "lapsed seat invoice not voided; the next pass tries again",
        );
      }
    }
    return outcome;
  }
}
