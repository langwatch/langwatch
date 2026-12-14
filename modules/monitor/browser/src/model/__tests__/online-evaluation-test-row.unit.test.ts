import { describe, expect, it } from "vitest";

import { testRowLinesOf } from "../online-evaluation-test-row.ts";

const TRACE_ID = "d4e5f60718293a4b5c6d7e8f7f3a91c2";

describe("testRowLinesOf", () => {
  /** @scenario "A Test it row with no text in its variables is named by its trace" */
  it("names a trace whose only variable is a number by its short id", () => {
    expect(testRowLinesOf({ traceId: TRACE_ID, variables: { matched: 0 } })).toEqual({
      title: "trace 7f3a91c2",
      subtitle: "matched 0",
    });
  });

  /** @scenario "A Test it row with no text in its variables is named by its trace" */
  it("reads every value by name, numbers grouped, empty ones as empty", () => {
    expect(
      testRowLinesOf({
        traceId: TRACE_ID,
        variables: { matched: true, tokens: 48210, input: "", note: null },
      }),
    ).toEqual({
      title: "trace 7f3a91c2",
      subtitle: "matched true · tokens 48,210 · input empty · note empty",
    });
  });

  /** @scenario "A Test it row with no text in its variables is named by its trace" */
  it("shortens an id past its trace_ prefix, which every id shares", () => {
    expect(
      testRowLinesOf({ traceId: "trace_lK2x9QmZ7f3a91c2", variables: { matched: 1 } }).title,
    ).toBe("trace 7f3a91c2");
  });

  /** @scenario "A Test it row with no text in its variables is named by its trace" */
  it("does not take a number written as text for a headline", () => {
    expect(testRowLinesOf({ traceId: TRACE_ID, variables: { matched: "0" } }).title).toBe(
      "trace 7f3a91c2",
    );
  });

  /** @scenario "A Test it row with no text in its variables is named by its trace" */
  it("reads the first two texts as the trace's lines", () => {
    expect(
      testRowLinesOf({
        traceId: TRACE_ID,
        variables: { input: "Invoice batch\nfor 31 suppliers", output: "Done", matched: 1 },
      }),
    ).toEqual({ title: "Invoice batch for 31 suppliers", subtitle: "Done" });
  });

  /** @scenario "A Test it row with no text in its variables is named by its trace" */
  it("puts the short id and the other values under a single text", () => {
    expect(
      testRowLinesOf({ traceId: TRACE_ID, variables: { input: "Match PO 4471", tokens: 2804 } }),
    ).toEqual({ title: "Match PO 4471", subtitle: "trace 7f3a91c2 · tokens 2,804" });
    expect(testRowLinesOf({ traceId: TRACE_ID, variables: { input: "Hi" } }).subtitle).toBe(
      "trace 7f3a91c2",
    );
  });
});
