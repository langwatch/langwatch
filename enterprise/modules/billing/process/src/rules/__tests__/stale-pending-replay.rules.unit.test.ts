/**
 * A pending meter total is replayed only while Stripe still remembers its identifier.
 * @see specs/licensing/billing-meter-dispatch.feature
 */

import { describe, expect, it } from "vitest";

import { checkPendingReplay, PENDING_REPLAY_SAFE_MS } from "../stale-pending-replay.rules.ts";

const NOW_MS = Date.UTC(2026, 11, 1, 12, 0, 30);

describe("checkPendingReplay()", () => {
  describe("given a pending total first written just under 23 hours ago", () => {
    /** @scenario "A pending total first written less than 23 hours ago is sent again" */
    it("replays it under its identifier", () => {
      expect(
        checkPendingReplay({ pendingSinceMs: NOW_MS - PENDING_REPLAY_SAFE_MS + 1, nowMs: NOW_MS }),
      ).toBe("replay");
    });
  });

  describe("given a pending total first written exactly 23 hours ago", () => {
    /** @scenario "A pending total first written more than 23 hours ago is held for an operator" */
    it("holds it", () => {
      expect(
        checkPendingReplay({ pendingSinceMs: NOW_MS - PENDING_REPLAY_SAFE_MS, nowMs: NOW_MS }),
      ).toBe("hold");
    });
  });

  describe("given a pending total with no recorded start", () => {
    /** @scenario "A pending total with no recorded start is held for an operator" */
    it("holds it", () => {
      expect(checkPendingReplay({ pendingSinceMs: null, nowMs: NOW_MS })).toBe("hold");
    });
  });
});
