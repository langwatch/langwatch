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
  const shortfall = { filed: 5, marked: 2, window, markedForPerson: 1 };

  it("is gone when no trace of anyone is left in the window, as retention leaves it", () => {
    expect(isShortfallGone({ shortfall, tracesInWindow: 0, markedForPersonNow: 1 })).toBe(true);
  });

  it("is gone when requests for the same person marked the rest since filing", () => {
    expect(isShortfallGone({ shortfall, tracesInWindow: 40, markedForPersonNow: 4 })).toBe(true);
  });

  it("is not gone while traces remain and the person's requests marked fewer, or without a window", () => {
    expect(isShortfallGone({ shortfall, tracesInWindow: 40, markedForPersonNow: 3 })).toBe(false);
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
  it("keeps the other requests for this person's user ID", () => {
    const requests = [
      { requestId: "r1", subjectKind: "user_id", subjectUserId: "ana" },
      { requestId: "r2", subjectKind: "user_id", subjectUserId: "ben" },
      { requestId: "r3", subjectKind: "traces", subjectUserId: null },
      { requestId: "r4", subjectKind: "user_id", subjectUserId: "ana" },
    ];
    expect(samePersonRequestIds({ requests, userId: "ana" })).toEqual(["r1", "r4"]);
    expect(samePersonRequestIds({ requests, userId: "ana", requestId: "r4" })).toEqual(["r1"]);
  });
});
