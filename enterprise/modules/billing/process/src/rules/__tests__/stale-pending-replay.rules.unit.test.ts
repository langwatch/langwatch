/**
 * A pending meter total is replayed blindly only while Stripe still remembers its identifier.
 * @see specs/licensing/billing-meter-dispatch.feature
 */

import { describe, expect, it } from "vitest";

import {
  checkPendingReplay,
  PENDING_REPLAY_SAFE_MS,
  settleStalePending,
} from "../stale-pending-replay.rules.ts";

const HOUR_MS = 60 * 60 * 1000;
const NOW_MS = Date.UTC(2026, 11, 1, 12, 0, 30);

describe("checkPendingReplay()", () => {
  describe("given a pending total younger than 23 hours", () => {
    /** @scenario "A stale pending total the meter never received is sent again" */
    it("answers fresh, so it is replayed under its identifier", () => {
      const writtenAt = NOW_MS - PENDING_REPLAY_SAFE_MS + 1;
      expect(
        checkPendingReplay({ pendingSinceMs: writtenAt, lastWriteMs: writtenAt, nowMs: NOW_MS }),
      ).toEqual({ kind: "fresh" });
    });
  });

  describe("given a pending total written 30 hours ago and last touched a minute later", () => {
    /** @scenario "A stale pending total the meter never received is sent again" */
    it("answers stale with a minute-aligned window from its start to two minutes after its last write", () => {
      const writtenAt = Date.UTC(2026, 10, 30, 6, 0, 45);
      const check = checkPendingReplay({
        pendingSinceMs: writtenAt,
        lastWriteMs: writtenAt + 60_000,
        nowMs: writtenAt + 30 * HOUR_MS,
      });

      expect(check).toEqual({
        kind: "stale",
        startTimeSec: Date.UTC(2026, 10, 30, 6, 0) / 1000,
        endTimeSec: Date.UTC(2026, 10, 30, 6, 3) / 1000,
      });
    });
  });

  describe("given an old pending total with no recorded start", () => {
    /** @scenario "A stale pending total whose send time is unknown is held for an operator" */
    it("answers unknown, judging its age by the last write", () => {
      expect(
        checkPendingReplay({
          pendingSinceMs: null,
          lastWriteMs: NOW_MS - 30 * HOUR_MS,
          nowMs: NOW_MS,
        }),
      ).toEqual({ kind: "unknown" });
    });
  });
});

describe("settleStalePending()", () => {
  /** @scenario "A stale pending total the meter never received is sent again" */
  it("replays when the meter holds nothing in the window", () => {
    expect(settleStalePending({ meteredValue: 0, pendingValue: 0.3 })).toBe("replay");
  });

  /** @scenario "A stale pending total the meter already holds is confirmed without sending it again" */
  it.each([
    ["a count", 50, 50],
    ["a fixed-place dollar amount", 0.30000000000000004, 0.3],
    ["a negative correction", -500, -500],
  ])("answers landed when the meter holds exactly %s", (_case, meteredValue, pendingValue) => {
    expect(settleStalePending({ meteredValue, pendingValue })).toBe("landed");
  });

  /** @scenario "A stale pending total the meter cannot account for is held for an operator" */
  it("holds when the meter holds another amount", () => {
    expect(settleStalePending({ meteredValue: 80, pendingValue: 50 })).toBe("hold");
  });
});
