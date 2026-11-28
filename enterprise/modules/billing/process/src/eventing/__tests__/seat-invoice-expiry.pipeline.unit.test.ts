/**
 * @vitest-environment node
 *
 * billing_seat_invoice_expiry: a scheduled process every 15 minutes whose one intent voids the
 * seat invoices left unpaid past their lifetime, then prunes its own outbox rows.
 * @see specs/licensing/role-change-seat.feature
 */
import { intentAccessorOf } from "@langwatch/eventing/testing";
import { describe, expect, it, vi } from "vitest";

import { billingProcessModule } from "../../billing.module.ts";
import type { SeatInvoiceExpiryDeps } from "../seat-invoice-expiry.intent.ts";
import {
  buildSeatInvoiceExpiryPipeline,
  seatInvoiceExpiryEventing,
} from "../seat-invoice-expiry.pipeline.ts";
import {
  SEAT_INVOICE_EXPIRY_INTERVAL_MS,
  SEAT_INVOICE_EXPIRY_PIPELINE_NAME,
  SEAT_INVOICE_EXPIRY_PROCESS_NAME,
  seatInvoiceExpiryWake,
} from "../seat-invoice-expiry.process.ts";

const NOW = Date.parse("2026-11-28T12:00:00Z");
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function built(overrides: Partial<SeatInvoiceExpiryDeps> = {}) {
  const deps = {
    expire: vi.fn<SeatInvoiceExpiryDeps["expire"]>(async () => ({ voided: 0, failed: 0 })),
    deleteDispatchedBefore: vi.fn<SeatInvoiceExpiryDeps["deleteDispatchedBefore"]>(async () => 0),
    now: () => NOW,
    ...overrides,
  };
  const definition = buildSeatInvoiceExpiryPipeline(deps);
  const process = definition.processManagers.get(SEAT_INVOICE_EXPIRY_PROCESS_NAME);
  if (!process) throw new Error("the declaration built no seat invoice expiry process manager");
  return { deps, definition, process };
}

async function deliver(process: ReturnType<typeof built>["process"], at: number) {
  await process.config.intents!.expire!.run(
    { scheduledFor: at },
    {
      processName: SEAT_INVOICE_EXPIRY_PROCESS_NAME,
      projectId: "global",
      processKey: "global",
      tenantId: "global",
      messageKey: `expire:${at}`,
      attempt: 1,
    },
  );
}

function wake(at: number) {
  return seatInvoiceExpiryWake(
    { lastPassAt: null },
    {
      at,
      now: at,
      key: SEAT_INVOICE_EXPIRY_PROCESS_NAME,
      projectId: "__global__",
      intent: intentAccessorOf({
        expire: (messageKey, payload) => ({ messageKey, intentType: "expire", payload }),
      }),
    },
  );
}

describe("given billing's seat invoice expiry declaration", () => {
  /** @scenario "The seat invoice expiry runs every 15 minutes" */
  it("is installed with the module and wakes every 15 minutes", () => {
    const { definition, process } = built();

    expect(seatInvoiceExpiryEventing.pipeline).toBe(SEAT_INVOICE_EXPIRY_PIPELINE_NAME);
    expect(billingProcessModule.eventing?.pipeline.split(", ")).toContain(
      SEAT_INVOICE_EXPIRY_PIPELINE_NAME,
    );
    expect(definition.metadata.name).toBe(SEAT_INVOICE_EXPIRY_PIPELINE_NAME);
    expect(definition.eventSubscribers.size).toBe(0);
    expect(process.config.schedule?.everyMs).toBe(SEAT_INVOICE_EXPIRY_INTERVAL_MS);
    expect(SEAT_INVOICE_EXPIRY_INTERVAL_MS).toBe(15 * 60 * 1000);
  });

  describe("when it wakes", () => {
    /** @scenario "The seat invoice expiry runs every 15 minutes" */
    it("asks for one pass, keyed by the wake, and records when it ran", () => {
      const first = wake(NOW);
      const redelivered = wake(NOW);

      expect(first.state).toEqual({ lastPassAt: NOW });
      expect(first.intents).toHaveLength(1);
      expect(first.intents?.[0]).toMatchObject({
        intentType: "expire",
        payload: { scheduledFor: NOW },
      });
      expect(first.intents?.[0]?.messageKey).toBe(redelivered.intents?.[0]?.messageKey);
      expect(wake(NOW + SEAT_INVOICE_EXPIRY_INTERVAL_MS).intents?.[0]?.messageKey).not.toBe(
        first.intents?.[0]?.messageKey,
      );
    });
  });

  describe("when the expire intent runs", () => {
    it("runs one pass and prunes its outbox rows older than a week", async () => {
      const { deps, process } = built({
        expire: vi.fn(async () => ({ voided: 1, failed: 1 })),
      });

      await deliver(process, NOW);

      expect(deps.expire).toHaveBeenCalledTimes(1);
      expect(deps.deleteDispatchedBefore).toHaveBeenCalledWith({
        processName: SEAT_INVOICE_EXPIRY_PROCESS_NAME,
        before: NOW - WEEK_MS,
      });
    });

    it("swallows a failed outbox retention", async () => {
      const { process } = built({
        deleteDispatchedBefore: vi.fn(async () => {
          throw new Error("process store unavailable");
        }),
      });

      await expect(deliver(process, NOW)).resolves.toBeUndefined();
    });
  });
});
