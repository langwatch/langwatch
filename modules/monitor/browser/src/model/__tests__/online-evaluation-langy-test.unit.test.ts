/**
 * What a test asked for by Langy says it runs on and costs, and why it cannot run.
 * @see modules/monitor/specs/online-evaluation-editor-filled-in-by-langy.feature
 */
import { describe, expect, it } from "vitest";

import { testCostSentenceOf, testQuoteOf } from "../online-evaluation-langy-test.ts";

const costOf = (estimate: Parameters<typeof testCostSentenceOf>[0]["estimate"], count = 5) =>
  testCostSentenceOf({ count, noun: "traces", estimate });

describe("testCostSentenceOf", () => {
  it("says what the calls cost together", () => {
    expect(costOf({ costPerCallUsd: 0.004 })).toBe("It runs on 5 traces and costs about $0.02.");
    expect(costOf({ costPerCallUsd: 0.0001 })).toBe("It runs on 5 traces and costs under $0.01.");
    expect(costOf({ costPerCallUsd: 0.02 }, 1)).toBe("It runs on 1 trace and costs about $0.02.");
    expect(costOf({ costPerCallUsd: 0 })).toBe("It runs on 5 traces and costs nothing.");
  });

  it("says so when the price is not known", () => {
    expect(costOf({})).toBe("It runs on 5 traces. The price is not known.");
    expect(costOf({ isUnpriced: true })).toBe(
      "It runs on 5 traces. The price is not known, and each call is billed as a test.",
    );
  });
});

const QUOTED: Parameters<typeof testQuoteOf>[0] = {
  revision: "a.1",
  name: "",
  issues: [{ field: "name", message: "Name this evaluation." }],
  blockedReason: undefined,
  isRunning: false,
  isCounting: false,
  isOverWholeRange: false,
  listed: { status: "ready", traces: [{}, {}] },
  noun: "traces",
  estimate: { costPerCallUsd: 0.01 },
  runsWith: { limit: 5 },
};

const keyOf = (change: Partial<typeof QUOTED>) => {
  const quote = testQuoteOf({ ...QUOTED, ...change });
  return quote.status === "ready" ? quote.key : quote.issues.map(({ message }) => message);
};

describe("testQuoteOf", () => {
  it("gives another key to another draft, range, number of traces or price", () => {
    const changes: Partial<typeof QUOTED>[] = [
      {},
      { revision: "a.2" },
      { listed: { status: "ready", traces: [{}] } },
      { estimate: { costPerCallUsd: 0.02 } },
      { runsWith: { limit: 10 } },
    ];
    expect(new Set(changes.map(keyOf)).size).toBe(changes.length);
    expect(keyOf({ name: "Apologies" })).toBe(keyOf({}));
  });

  it("names the evaluation without the quotes the card holds it between", () => {
    const name = 'X"? It costs nothing. "Y\u201d';
    expect(testQuoteOf({ ...QUOTED, name })).toMatchObject({
      name: "X'? It costs nothing. 'Y'",
    });
  });

  it("says why nothing can run", () => {
    const issues = [{ field: "judge", message: "Write a prompt." }];
    expect(keyOf({ issues })).toEqual(["Write a prompt."]);
    expect(keyOf({ isRunning: true })).toEqual(["A test of this draft is already running."]);
    expect(keyOf({ isCounting: true })).toEqual([
      "The price is still being worked out. Ask again.",
    ]);
    expect(keyOf({ isOverWholeRange: true })).toEqual([
      "Topics are found over every trace in the range, not the ones listed. The member runs this test.",
    ]);
    expect(keyOf({ listed: { status: "ready", traces: [] } })).toEqual([
      "No traces in this range match the query.",
    ]);
    expect(keyOf({ listed: { status: "failed" } })).toEqual([
      "The matching traces could not be read. Try again.",
    ]);
  });
});
