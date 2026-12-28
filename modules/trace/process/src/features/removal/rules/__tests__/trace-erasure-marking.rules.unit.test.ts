/**
 * @vitest-environment node
 * How a project's marking compares with what filing counted there (#11118).
 * Spec: modules/trace/specs/trace-removal.feature
 */
import { describe, expect, it } from "vitest";

import { checkMarking, markingShortfallReason } from "../trace-erasure-marking.rules.ts";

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
