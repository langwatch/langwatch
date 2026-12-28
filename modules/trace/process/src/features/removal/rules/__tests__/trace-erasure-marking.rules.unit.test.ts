/**
 * @vitest-environment node
 * How a project's marking compares with what filing counted there (#11118).
 * Spec: modules/trace/specs/trace-removal.feature
 */
import { describe, expect, it } from "vitest";

import {
  checkMarking,
  isShortfallGone,
  markingShortfallReason,
  samePersonRequestIds,
} from "../trace-erasure-marking.rules.ts";

describe("checkMarking", () => {
  it("is complete when marking found at least what was filed, and unrecorded without a count", () => {
    expect(checkMarking({ filed: { traceCount: 5 }, marked: 5 })).toEqual({ outcome: "complete" });
    expect(checkMarking({ filed: { traceCount: 5 }, marked: 7 })).toEqual({ outcome: "complete" });
    expect(checkMarking({ filed: undefined, marked: 0 })).toEqual({ outcome: "unrecorded" });
  });

  it("names the difference when marking found fewer", () => {
    const check = checkMarking({ filed: { traceCount: 5 }, marked: 2 });
    expect(check).toEqual({ outcome: "short", shortfall: { filed: 5, marked: 2 } });
    if (check.outcome !== "short") throw new Error("expected a shortfall");
    expect(markingShortfallReason(check.shortfall)).toBe(
      "Marking found 2 of the 5 traces filed in this project",
    );
  });
});

describe("isShortfallGone", () => {
  const window = { fromOccurredAt: 1, toOccurredAt: 9 };
  const shortfall = { filed: 5, marked: 3, window, markedForPerson: 1 };

  it("is gone when no trace of anyone is left in the window, as retention leaves it", () => {
    expect(isShortfallGone({ shortfall, tracesInWindow: 0, markedForPersonNow: 1 })).toBe(true);
  });

  it("is gone when the person's requests together marked every filed trace since filing", () => {
    expect(isShortfallGone({ shortfall, tracesInWindow: 40, markedForPersonNow: 6 })).toBe(true);
  });

  it("is not gone when they marked fewer distinct traces than were filed, or without a window", () => {
    expect(isShortfallGone({ shortfall, tracesInWindow: 40, markedForPersonNow: 5 })).toBe(false);
    expect(
      isShortfallGone({
        shortfall: { filed: 5, marked: 0 },
        tracesInWindow: 0,
        markedForPersonNow: 9,
      }),
    ).toBe(false);
  });
});

describe("samePersonRequestIds", () => {
  it("keeps the requests for this person's user ID, and this request", () => {
    const requests = [
      { requestId: "r1", subjectKind: "user_id", subjectUserId: "ana" },
      { requestId: "r2", subjectKind: "user_id", subjectUserId: "ben" },
      { requestId: "r3", subjectKind: "traces", subjectUserId: null },
    ];
    expect(samePersonRequestIds({ requests, userId: "ana" })).toEqual(["r1"]);
    expect(samePersonRequestIds({ requests, userId: "ana", requestId: "r9" })).toEqual([
      "r1",
      "r9",
    ]);
    expect(samePersonRequestIds({ requests, userId: "ana", requestId: "r1" })).toEqual(["r1"]);
  });
});
