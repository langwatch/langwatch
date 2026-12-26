/** @see modules/monitor/specs/online-evaluation-editor-moved.feature */
import { describe, expect, it } from "vitest";

import { checkedConditionsOf, type KeptConditions } from "../online-evaluation-preconditions.ts";

const REFUND = { field: "input", rule: "contains", value: "refund" };

function listOf(...conditions: Extract<KeptConditions, { kind: "list" }>["conditions"]) {
  return { kind: "list", conditions } as const;
}

describe("given the conditions an evaluation kept", () => {
  /** @scenario "Test it and the estimate apply the kept conditions" */
  it("gives the complete ones, and leaves out one still being written", () => {
    const kept = listOf(
      REFUND,
      { ...REFUND, value: "" },
      { field: "metadata.value", rule: "is", value: "web", key: "" },
    );
    expect(checkedConditionsOf({ kept, isBatch: false })).toEqual([REFUND]);
  });

  /** @scenario "Test it and the estimate apply the kept conditions" */
  it("gives none for a batch, which judges all it matched", () => {
    expect(checkedConditionsOf({ kept: listOf(REFUND), isBatch: true })).toBeUndefined();
  });

  /** @scenario "Test it and the estimate apply the kept conditions" */
  it("gives none for the empty value of older rows", () => {
    expect(
      checkedConditionsOf({ kept: { kind: "stored", value: {} }, isBatch: false }),
    ).toBeUndefined();
  });
});
