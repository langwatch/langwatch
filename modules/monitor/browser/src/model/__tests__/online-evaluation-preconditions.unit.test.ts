import type { KeptConditions } from "@langwatch/monitor-contract/draft";
/** @see modules/monitor/specs/online-evaluation-editor-moved.feature */
import { describe, expect, it } from "vitest";

import { checkedConditionsOf, hasKeptConditions } from "../online-evaluation-preconditions.ts";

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

  /** @scenario "Conditions no run can read show under Only when and judge nothing" */
  it("gives the condition no trace meets for the empty value of older rows", () => {
    const kept = { kind: "stored", value: {} } as const;
    expect(hasKeptConditions(kept)).toBe(true);
    expect(checkedConditionsOf({ kept, isBatch: false })).toEqual([
      { field: "traces.error", rule: "is", value: "query_only" },
    ]);
    expect(checkedConditionsOf({ kept, isBatch: true })).toBeUndefined();
  });

  /** @scenario "A list no run can read says that nothing is judged" */
  it("gives the condition no trace meets for a list no run can read", () => {
    expect(
      checkedConditionsOf({ kept: listOf(REFUND), isBatch: false, isUnreadable: true }),
    ).toEqual([{ field: "traces.error", rule: "is", value: "query_only" }]);
  });
});
