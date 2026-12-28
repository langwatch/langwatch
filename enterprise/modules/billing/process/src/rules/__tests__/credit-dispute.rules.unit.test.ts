// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * What one dispute's opening or win writes (ADR-250 decision 18), decided once for both repositories.
 * @see ../../../../specs/credits.feature
 */
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { disputeWriteOf } from "../credit-dispute.rules.ts";

const at = (iso: string) => Temporal.Instant.from(iso);
const opened = at("2026-02-01T09:00:00Z");
const now = at("2026-03-01T09:00:00Z");
const unstamped = { disputedAt: null, keptAt: null, refundedAt: null };

describe("disputeWriteOf", () => {
  describe("when a dispute opens", () => {
    it("writes an open row and the purchase's first-dispute stamp", () => {
      expect(
        disputeWriteOf({
          purchase: unstamped,
          disputes: [],
          mark: { stripeDisputeId: "dp_one", won: false },
          at: now,
        }),
      ).toEqual({
        outcome: "written",
        dispute: { stripeDisputeId: "dp_one", disputedAt: now, keptAt: null },
        created: true,
        purchase: { disputedAt: now, state: "disputed" },
      });
    });

    it("keeps an earlier first-dispute stamp and the refunded state", () => {
      const write = disputeWriteOf({
        purchase: { disputedAt: opened, keptAt: opened, refundedAt: opened },
        disputes: [],
        mark: { stripeDisputeId: "dp_two", won: false },
        at: now,
      });

      expect(write).toEqual({
        outcome: "written",
        dispute: { stripeDisputeId: "dp_two", disputedAt: now, keptAt: null },
        created: true,
        purchase: {},
      });
    });

    it("writes nothing for a dispute already on a row", () => {
      expect(
        disputeWriteOf({
          purchase: { ...unstamped, disputedAt: opened },
          disputes: [{ stripeDisputeId: "dp_one", disputedAt: opened, keptAt: null }],
          mark: { stripeDisputeId: "dp_one", won: false },
          at: now,
        }),
      ).toEqual({ outcome: "unchanged" });
    });
  });

  describe("when a dispute is won", () => {
    it("closes its open row and keeps the purchase once none is open", () => {
      expect(
        disputeWriteOf({
          purchase: { ...unstamped, disputedAt: opened },
          disputes: [{ stripeDisputeId: "dp_one", disputedAt: opened, keptAt: null }],
          mark: { stripeDisputeId: "dp_one", won: true },
          at: now,
        }),
      ).toEqual({
        outcome: "written",
        dispute: { stripeDisputeId: "dp_one", disputedAt: opened, keptAt: now },
        created: false,
        purchase: { keptAt: now, state: "kept" },
      });
    });

    it("counts the win from the previous release's recorded win", () => {
      const write = disputeWriteOf({
        purchase: { disputedAt: opened, keptAt: opened, refundedAt: null },
        disputes: [{ stripeDisputeId: "dp_one", disputedAt: opened, keptAt: null }],
        mark: { stripeDisputeId: "dp_one", won: true },
        at: now,
      });

      expect(write).toMatchObject({
        outcome: "written",
        dispute: { keptAt: opened },
        purchase: { state: "kept" },
      });
    });

    it("writes a dispute of no length when its opening was never seen", () => {
      expect(
        disputeWriteOf({
          purchase: unstamped,
          disputes: [],
          mark: { stripeDisputeId: "dp_one", won: true },
          at: now,
        }),
      ).toEqual({
        outcome: "written",
        dispute: { stripeDisputeId: "dp_one", disputedAt: now, keptAt: now },
        created: true,
        purchase: { disputedAt: now, keptAt: now, state: "kept" },
      });
    });

    it("leaves the purchase disputed while another dispute is still open", () => {
      const write = disputeWriteOf({
        purchase: { ...unstamped, disputedAt: opened },
        disputes: [
          { stripeDisputeId: "dp_one", disputedAt: opened, keptAt: null },
          { stripeDisputeId: "dp_two", disputedAt: opened, keptAt: null },
        ],
        mark: { stripeDisputeId: "dp_one", won: true },
        at: now,
      });

      expect(write).toMatchObject({ outcome: "written", dispute: { keptAt: now }, purchase: null });
    });

    it("writes nothing for a win already recorded", () => {
      expect(
        disputeWriteOf({
          purchase: { disputedAt: opened, keptAt: opened, refundedAt: null },
          disputes: [{ stripeDisputeId: "dp_one", disputedAt: opened, keptAt: opened }],
          mark: { stripeDisputeId: "dp_one", won: true },
          at: now,
        }),
      ).toEqual({ outcome: "unchanged" });
    });

    it("writes nothing once the purchase was refunded", () => {
      expect(
        disputeWriteOf({
          purchase: { ...unstamped, disputedAt: opened, refundedAt: opened },
          disputes: [{ stripeDisputeId: "dp_one", disputedAt: opened, keptAt: null }],
          mark: { stripeDisputeId: "dp_one", won: true },
          at: now,
        }),
      ).toEqual({ outcome: "unchanged" });
    });
  });
});
