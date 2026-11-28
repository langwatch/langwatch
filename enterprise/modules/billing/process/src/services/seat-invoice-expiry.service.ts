// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type { StripeInvoicesChannel } from "../channels/stripe-invoices.channel.ts";
import { SEAT_INVOICE_LIFETIME_SECONDS } from "../rules/seat-invoice.rules.ts";

const logger = createLogger("langwatch:billing:seatInvoiceExpiry");

/** What one expiry pass did. */
export type SeatInvoiceExpiryOutcome = { voided: number; failed: number };

/**
 * Voids every seat invoice left unpaid past its lifetime (specs/licensing/role-change-seat.feature),
 * so a late payment can never take money for a seat nobody is waiting on. A seat invoice paid
 * meanwhile is refused by the provider and left as it is: its paid callback raises the seat line.
 */
export class SeatInvoiceExpiryService {
  private constructor(
    private readonly dependencies: {
      stripeInvoices: Pick<StripeInvoicesChannel, "findOpenSeatInvoicesBefore" | "voidInvoice">;
      now: () => number;
    },
  ) {}

  static create({
    stripeInvoices,
    now = () => Math.floor(nowInstant().epochMilliseconds / 1000),
  }: {
    stripeInvoices: Pick<StripeInvoicesChannel, "findOpenSeatInvoicesBefore" | "voidInvoice">;
    /** Epoch seconds. */
    now?: () => number;
  }): SeatInvoiceExpiryService {
    return new SeatInvoiceExpiryService({ stripeInvoices, now });
  }

  /** One pass over every lapsed seat invoice; one refusal never stops the next. */
  async voidLapsed(): Promise<SeatInvoiceExpiryOutcome> {
    const { stripeInvoices, now } = this.dependencies;
    const createdBefore = now() - SEAT_INVOICE_LIFETIME_SECONDS;
    const outcome: SeatInvoiceExpiryOutcome = { voided: 0, failed: 0 };
    for (const invoice of await stripeInvoices.findOpenSeatInvoicesBefore({ createdBefore })) {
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
