import { describe, expect, it } from "vitest";

import { spanCallsOf, spendRecordsOf } from "../pii-span-calls.rules.ts";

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
        { texts: ["aa", "b"], recordKey: "t:1", callDurationsMs: [30] },
        { texts: ["cccccc"], recordKey: "t:2", callDurationsMs: [60] },
      ]);
    });
  });
});
