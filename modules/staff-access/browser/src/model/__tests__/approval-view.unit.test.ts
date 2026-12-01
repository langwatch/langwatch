/**
 * The approval page's countdown text.
 * @see modules/staff-access/specs/staff-access-pages.feature
 */
import { describe, expect, it } from "vitest";

import { formatCountdown, sessionDeadline } from "../approval-view.ts";

const ms = ({ h = 0, m = 0, s = 0 }: { h?: number; m?: number; s?: number }): number =>
  ((h * 60 + m) * 60 + s) * 1000;

describe("formatCountdown", () => {
  /** @scenario "The approval countdown reads in hours and minutes" */
  it("reads hours and minutes for a two hour request", () => {
    expect(formatCountdown(ms({ h: 1, m: 59, s: 44 }))).toBe("1 h 59 min");
  });

  it("drops the minutes on a whole hour", () => {
    expect(formatCountdown(ms({ h: 2 }))).toBe("2 h");
  });

  it("reads minutes and seconds under an hour", () => {
    expect(formatCountdown(ms({ m: 9, s: 41 }))).toBe("9 min 41 s");
    expect(formatCountdown(ms({ m: 5 }))).toBe("5 min");
  });

  it("reads seconds under a minute, rounding part of a second up", () => {
    expect(formatCountdown(ms({ s: 41 }) - 500)).toBe("41 s");
  });

  it("never goes negative", () => {
    expect(formatCountdown(-5_000)).toBe("0 s");
  });
});

describe("sessionDeadline", () => {
  const nowMs = Date.parse("2026-11-02T10:00:00Z");
  const deadline = (session: Partial<Parameters<typeof sessionDeadline>[0]["session"]>) =>
    sessionDeadline({
      session: {
        status: "pending",
        expiresAt: "2026-11-02T10:09:00Z",
        accessExpiresAt: null,
        revokedAt: null,
        ...session,
      },
      nowMs,
    });

  /** @scenario "An approved request says how long its agent has to start" */
  it("counts down to the pickup of an approval and dates the end of a live hour", () => {
    expect(deadline({ status: "approved" })).toEqual({
      kind: "text",
      label: "9 min left to start",
    });
    expect(deadline({ status: "redeemed", accessExpiresAt: "2026-11-02T10:40:00Z" })).toEqual({
      kind: "date",
      at: "2026-11-02T10:40:00Z",
    });
  });

  /** @scenario "A denied request never started" */
  it("says a denied request never started, though its own expiry is still ahead", () => {
    expect(deadline({ status: "denied" })).toEqual({ kind: "text", label: "Never started" });
  });

  it("dates a request that ran out, and one that was revoked", () => {
    expect(deadline({ expiresAt: "2026-11-02T09:00:00Z" })).toEqual({
      kind: "date",
      at: "2026-11-02T09:00:00Z",
    });
    expect(deadline({ status: "revoked", revokedAt: "2026-11-02T09:30:00Z" })).toEqual({
      kind: "date",
      at: "2026-11-02T09:30:00Z",
    });
  });
});
