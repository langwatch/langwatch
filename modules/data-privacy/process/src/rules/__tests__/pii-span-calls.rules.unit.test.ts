import { describe, expect, it } from "vitest";

import { piiRedactionCostNanoUsd, piiRedactionSpendFact } from "../pii-redaction-spend.rules.ts";
import { spanCallsOf, spanRoundsOf, spendRecordsOf } from "../pii-span-calls.rules.ts";

const span = (name: string, ...lengths: number[]) =>
  lengths.map((length, i) => ({ name: `${name}${i}`, item: { text: "x".repeat(length) } }));
const names = (calls: { name: string }[][]) => calls.map((call) => call.map(({ name }) => name));

describe("spanCallsOf", () => {
  describe("when the spans fit one call together", () => {
    it("sends them in one call, in order", () => {
      expect(names(spanCallsOf([span("a", 10, 20), span("b", 30)], 100))).toEqual([
        ["a0", "a1", "b0"],
      ]);
    });
  });

  describe("when the next span would pass the limit", () => {
    it("starts a new call and never cuts a span", () => {
      expect(names(spanCallsOf([span("a", 60), span("b", 30, 30), span("c", 10)], 100))).toEqual([
        ["a0"],
        ["b0", "b1", "c0"],
      ]);
    });
  });

  describe("when one span is over the limit by itself", () => {
    it("sends it alone", () => {
      expect(names(spanCallsOf([span("a", 10), span("b", 150), span("c", 10)], 100))).toEqual([
        ["a0"],
        ["b0"],
        ["c0"],
      ]);
    });
  });

  describe("when a span has nothing to send", () => {
    it("makes no call for it", () => {
      expect(spanCallsOf([[], []], 100)).toEqual([]);
    });
  });
});

describe("spendRecordsOf", () => {
  describe("when the call holds one record", () => {
    it("prices the whole batch under its key", () => {
      expect(
        spendRecordsOf({ input: { texts: ["ab", "c"], recordKey: "t:s" }, callDurationsMs: [90] }),
      ).toEqual([{ texts: ["ab", "c"], recordKey: "t:s", callDurationsMs: [90] }]);
    });
  });

  describe("when the call holds several records", () => {
    it("prices each record's texts under its own key and shares the cost by characters", () => {
      expect(
        spendRecordsOf({
          input: { texts: ["aa", "b", "cccccc"], recordKeys: ["t:1", "t:1", "t:2"] },
          callDurationsMs: [90],
        }),
      ).toEqual([
        { texts: ["aa", "b"], recordKey: "t:1", callDurationsMs: [90], costShare: 1 / 3 },
        { texts: ["cccccc"], recordKey: "t:2", callDurationsMs: [90], costShare: 2 / 3 },
      ]);
    });

    it("stores one call's cost in all, its request fee counted once", () => {
      const records = spendRecordsOf({
        input: { texts: ["aa", "b", "cccccc"], recordKeys: ["t:1", "t:1", "t:2"] },
        callDurationsMs: [90],
      });
      const stored = records.map((record) =>
        piiRedactionSpendFact({
          ...record,
          key: new Uint8Array(32),
          organizationId: "org",
          projectId: "project",
          free: false,
          occurredAt: 0,
        }),
      );

      expect(stored.reduce((total, fact) => total + fact.costNanoUsd, 0)).toBe(
        piiRedactionCostNanoUsd({ durationMs: 90 }),
      );
    });
  });
});

describe("spanRoundsOf", () => {
  describe("when a span is delivered twice", () => {
    it("puts the repeat in a later round and keeps the order", () => {
      const each = (spanId: string) => ({ span: { traceId: "t", spanId } });
      const [a, b, a2] = [each("a"), each("b"), each("a")];

      expect(spanRoundsOf([a, b, a2])).toEqual([[a, b], [a2]]);
    });
  });
});
