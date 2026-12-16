/**
 * @vitest-environment node
 * The expiry pass voids every seat invoice left unpaid past its lifetime, and only those.
 * @see ../../../../../../../specs/licensing/role-change-seat.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryStripeInvoicesChannel } from "../../channels/memory/memory.stripe-invoices.channel.ts";
import type { BillingInvoice } from "../../rules/billing-stripe-shapes.rules.ts";
import { SEAT_INVOICE_LIFETIME_SECONDS } from "../../rules/seat-invoice.rules.ts";
import { SeatInvoiceExpiryService } from "../seat-invoice-expiry.service.ts";

const NOW = 1_800_000_000;

function invoiceOf({
  id,
  status = "open",
  created,
  customerId = "cus_acme",
}: {
  id: string;
  status?: BillingInvoice["status"];
  created: number;
  customerId?: string;
}): BillingInvoice {
  return {
    id,
    customerId,
    number: null,
    created,
    amountDue: 519,
    currency: "usd",
    status,
    pdfUrl: null,
    hostedUrl: `https://invoice.example/${id}`,
  };
}

function expiryOver(invoices: MemoryStripeInvoicesChannel) {
  return SeatInvoiceExpiryService.create({ stripeInvoices: invoices, now: () => NOW });
}

const PERIOD_END = NOW + 10 * 24 * 60 * 60;
const SEATS = { subscriptionId: "sub_stripe_1", seats: 3, periodEnd: PERIOD_END };
const LAPSED = NOW - SEAT_INVOICE_LIFETIME_SECONDS;

describe("SeatInvoiceExpiryService", () => {
  describe("when seat invoices of several customers lapsed unpaid", () => {
    /** @scenario "An open seat invoice past its lifetime is voided by the schedule" */
    it("voids each lapsed seat invoice and leaves every other invoice alone", async () => {
      const invoices = MemoryStripeInvoicesChannel.create();
      invoices.seed({
        invoice: invoiceOf({ id: "in_lapsed", created: LAPSED }),
        seatPurchase: SEATS,
      });
      invoices.seed({
        invoice: invoiceOf({ id: "in_lapsed_other", created: LAPSED - 60, customerId: "cus_b" }),
        seatPurchase: { subscriptionId: "sub_b", seats: 5, periodEnd: PERIOD_END },
      });
      invoices.seed({
        invoice: invoiceOf({ id: "in_fresh", created: LAPSED + 1 }),
        seatPurchase: SEATS,
      });
      invoices.seed({ invoice: invoiceOf({ id: "in_renewal", created: LAPSED - 60 }) });
      invoices.seed({
        invoice: invoiceOf({ id: "in_paid", status: "paid", created: LAPSED - 60 }),
        seatPurchase: SEATS,
      });

      expect(await expiryOver(invoices).voidLapsed()).toEqual({ voided: 2, failed: 0 });
      expect(invoices.voided.toSorted()).toEqual(["in_lapsed", "in_lapsed_other"]);
    });
  });

  describe("when a seat invoice's billing period ended before its day was up", () => {
    /** @scenario "A seat invoice never outlives the billing period it prices" */
    it("voids it at the period end, and keeps one whose period still runs", async () => {
      const invoices = MemoryStripeInvoicesChannel.create();
      invoices.seed({
        invoice: invoiceOf({ id: "in_period_over", created: NOW - 60 }),
        seatPurchase: { ...SEATS, periodEnd: NOW },
      });
      invoices.seed({
        invoice: invoiceOf({ id: "in_period_runs", created: NOW - 60 }),
        seatPurchase: SEATS,
      });

      expect(await expiryOver(invoices).voidLapsed()).toEqual({ voided: 1, failed: 0 });
      expect(invoices.voided).toEqual(["in_period_over"]);
    });
  });

  describe("when the provider refuses to void one, as for one paid meanwhile", () => {
    /** @scenario "An open seat invoice past its lifetime is voided by the schedule" */
    it("counts the refusal and leaves the next pass to try again", async () => {
      const invoices = MemoryStripeInvoicesChannel.create();
      invoices.seed({
        invoice: invoiceOf({ id: "in_lapsed", created: LAPSED }),
        seatPurchase: SEATS,
      });
      invoices.refuse({ operation: "voidInvoice", error: new Error("invoice is paid") });

      expect(await expiryOver(invoices).voidLapsed()).toEqual({ voided: 0, failed: 1 });
    });
  });
});
