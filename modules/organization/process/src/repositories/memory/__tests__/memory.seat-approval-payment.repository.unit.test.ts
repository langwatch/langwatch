/**
 * The in-process twin of the seat approval payments keeps a payment for the same week as Redis,
 * finds it again by the payment, and keeps the outcome once the approval landed.
 * @vitest-environment node
 * @see modules/organization/specs/seat-requests.feature
 */
import { describe, expect, it } from "vitest";

import { MemorySeatApprovalPaymentRepository } from "../memory.seat-approval-payment.repository.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const opening = { organizationId: "org_acme", seatRequestId: "seat-request-1", openedAt: 1_000 };
const payment = { kind: "invoice" as const, invoiceId: "in_seat", seats: 3 };
const approvedBy = { id: "user-ada", name: "Ada Admin", email: "ada@acme.example" };
const record = { ...opening, payment, approvedBy, approved: null };

describe("MemorySeatApprovalPaymentRepository", () => {
  describe("when a saved payment is read back", () => {
    it("returns it within the week and nothing after it", async () => {
      let now = 0;
      const payments = MemorySeatApprovalPaymentRepository.create({ now: () => now });
      await payments.save({ ...opening, payment, approvedBy });

      now = 6 * DAY_MS;
      await expect(payments.find(opening)).resolves.toEqual([record]);

      now = 7 * DAY_MS + 1;
      await expect(payments.find(opening)).resolves.toEqual([]);
      await expect(
        payments.findByPayment({ organizationId: opening.organizationId, payment }),
      ).resolves.toEqual([]);
    });

    it("keeps another opening of the same request apart", async () => {
      const payments = MemorySeatApprovalPaymentRepository.create();
      await payments.save({ ...opening, payment, approvedBy });

      await expect(payments.find({ ...opening, openedAt: 2_000 })).resolves.toEqual([]);
    });
  });

  describe("when billing's paid fact names the payment", () => {
    /** @scenario "The approval waiting on a payment is found by that payment" */
    it("finds the approval waiting on it, and none for another organization or payment", async () => {
      const payments = MemorySeatApprovalPaymentRepository.create();
      await payments.save({ ...opening, payment, approvedBy });

      await expect(
        payments.findByPayment({
          organizationId: opening.organizationId,
          payment: { kind: "invoice", invoiceId: "in_seat" },
        }),
      ).resolves.toEqual([record]);
      await expect(
        payments.findByPayment({ organizationId: "org_other", payment }),
      ).resolves.toEqual([]);
      await expect(
        payments.findByPayment({
          organizationId: opening.organizationId,
          payment: { kind: "invoice", invoiceId: "in_other" },
        }),
      ).resolves.toEqual([]);
    });

    /** @scenario "The approval waiting on a payment is found by that payment" */
    it("keeps the outcome once the approval landed", async () => {
      const payments = MemorySeatApprovalPaymentRepository.create();
      await payments.save({ ...opening, payment, approvedBy });

      await payments.markApproved({ ...opening, outcome: "promoted" });

      await expect(payments.find(opening)).resolves.toEqual([{ ...record, approved: "promoted" }]);
    });
  });
});
