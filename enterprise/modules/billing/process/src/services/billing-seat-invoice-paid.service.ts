// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import { HandledError } from "@langwatch/handled-error";
import { createLogger } from "@langwatch/observability";
import type Stripe from "stripe";

import type { BillingWebhookOrganizationRepository } from "../repositories/billing-webhook-organization.repository.ts";
import { purposeField, readSeatInvoice, readSeatPurpose } from "../rules/seat-invoice.rules.ts";
import type { BillingLifecycleAnnouncerService } from "./billing-lifecycle-announcer.service.ts";
import type { SeatPurchaseService } from "./seat-purchase.service.ts";

const logger = createLogger("langwatch:billing:seatInvoicePaid");

/** Thrown while the seat line is busy, so Stripe delivers the paid callback again. */
export class SeatInvoiceNotSettledYetError extends Error {
  constructor(invoiceId: string) {
    super(`The paid seat invoice ${invoiceId} could not raise its seat line yet`);
    this.name = "SeatInvoiceNotSettledYetError";
  }
}

/**
 * A paid seat invoice (specs/licensing/role-change-seat.feature): billing raises the seat line it
 * bought itself, then announces it, so the seat never waits on a browser tab or on organization
 * still holding a change for it. Settling twice raises the line once.
 */
export class BillingSeatInvoicePaidService {
  private constructor(
    private readonly dependencies: {
      organizations: Pick<BillingWebhookOrganizationRepository, "findByStripeCustomerId">;
      seatPurchases?: Pick<SeatPurchaseService, "settle">;
      announcer?: Pick<BillingLifecycleAnnouncerService, "seatInvoicePaid">;
    },
  ) {}

  static create(dependencies: {
    organizations: Pick<BillingWebhookOrganizationRepository, "findByStripeCustomerId">;
    seatPurchases?: Pick<SeatPurchaseService, "settle">;
    announcer?: Pick<BillingLifecycleAnnouncerService, "seatInvoicePaid">;
  }): BillingSeatInvoicePaidService {
    return new BillingSeatInvoicePaidService(dependencies);
  }

  /** A seat invoice, or a mid-period change invoice, may carry a seat a change waits on (§9). */
  async invoicePaid(invoice: Stripe.Invoice): Promise<void> {
    const seat = readSeatInvoice(invoice.metadata);
    const forSeats = invoice.billing_reason === "subscription_update" || seat.seatInvoice;
    const { seatPurchases, announcer } = this.dependencies;
    if (!forSeats || (!seatPurchases && !announcer)) return;
    const customerId =
      typeof invoice.customer === "string" ? invoice.customer : invoice.customer?.id;
    const organization = customerId
      ? await this.dependencies.organizations.findByStripeCustomerId(customerId)
      : null;
    if (!organization || !invoice.id) return;
    const organizationId = organization.id;
    if (seat.seatInvoice && seatPurchases) {
      await this.settle({
        organizationId,
        invoiceId: invoice.id,
        seats: seat.purpose.seats,
        seatPurchases,
      });
    }
    // The purpose kept on the invoice lets organization finish its change from this fact alone.
    await announcer?.seatInvoicePaid({
      organizationId,
      invoiceId: invoice.id,
      ...(seat.seatInvoice ? { seats: seat.purpose.seats } : {}),
      ...purposeField(readSeatPurpose(invoice.metadata)),
    });
  }

  /** A refusal is logged and the fact still announced; a busy line asks Stripe to come again. */
  private async settle({
    organizationId,
    invoiceId,
    seats,
    seatPurchases,
  }: {
    organizationId: string;
    invoiceId: string;
    seats: number;
    seatPurchases: Pick<SeatPurchaseService, "settle">;
  }): Promise<void> {
    let status: string;
    try {
      ({ status } = await seatPurchases.settle({
        organizationId,
        payment: { kind: "invoice", invoiceId, seats },
      }));
    } catch (error) {
      if (!HandledError.isHandled(error)) throw error;
      logger.error({ organizationId, invoiceId, error }, "paid seat invoice raised no seat line");
      return;
    }
    if (status === "open") throw new SeatInvoiceNotSettledYetError(invoiceId);
    if (status === "failed") {
      logger.error({ organizationId, invoiceId }, "paid seat invoice names no seat line to raise");
    }
  }
}
