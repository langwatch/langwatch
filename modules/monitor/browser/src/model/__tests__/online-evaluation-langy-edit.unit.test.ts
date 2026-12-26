/**
 * What Langy changed in a statement, and the condition forms it is taught.
 * @see modules/monitor/specs/online-evaluation-editor-edit-with-langy.feature
 */
import {
  MONITOR_CONDITION_EXAMPLES,
  recogniseMonitorCondition,
  type MonitorQueryItem,
} from "@langwatch/monitor-contract";
import { describe, expect, it } from "vitest";

import {
  litLinesOf,
  litPartsOf,
  matchedWordsOf,
  saysInWords,
} from "../online-evaluation-langy-edit.ts";
import { conditionWords, isFieldInScope } from "../online-evaluation-query-words.ts";

const BEFORE = "SELECT TraceId,\n  CapturedInput AS input\nFROM traces\nWHERE TraceName = 'chat'";

describe("litLinesOf()", () => {
  /** @scenario "Only the lines Langy changed are lit" */
  it("lights an added condition line", () => {
    const after = `${BEFORE}\n  AND TotalCost > 1`;
    expect(litLinesOf({ before: [BEFORE], after })).toEqual([5]);
  });

  /** @scenario "Only the lines Langy changed are lit" */
  it("leaves a moved line, and one that only gained a comma, as they were", () => {
    const after = [
      "SELECT TraceId,",
      "  CapturedInput AS input,",
      "  CapturedOutput AS output",
      "FROM traces",
      "WHERE TotalCost > 1",
      "  AND TraceName = 'chat'",
    ].join("\n");
    expect(litLinesOf({ before: [BEFORE], after })).toEqual([3, 5]);
  });
});

describe("litPartsOf()", () => {
  const condition = { text: "TotalCost > 1", kind: "trace_field" } as const;
  const custom = { text: "length(CapturedInput) > 9", kind: "custom" } as const;
  const input = { name: "input", expression: "CapturedInput" };

  it("lights new conditions and variables that read something else now", () => {
    const lit = litPartsOf({
      before: { conditions: [], variables: [input, { name: "text", expression: "TraceName" }] },
      after: {
        conditions: [condition],
        variables: [input, { name: "text", expression: "CapturedOutput" }],
      },
    });
    expect([...lit.conditions]).toEqual(["TotalCost > 1"]);
    expect([...lit.variables]).toEqual(["text"]);
  });

  it("says in words only conditions the sentence has words for", () => {
    const before = { conditions: [], variables: [] };
    for (const [added, isSaid] of [
      [condition, true],
      [custom, false],
    ] as const) {
      const parts = { conditions: [added], variables: [] };
      expect(saysInWords({ parts, lit: litPartsOf({ before, after: parts }) })).toBe(isSaid);
    }
  });
});

describe("matchedWordsOf()", () => {
  it.each([
    [
      { perDay: 1200, isAtLeast: false },
      { amount: "1,200 traces a day", rest: "match" },
    ],
    [
      { perDay: 1200, isAtLeast: true },
      { amount: "At least 1,200 traces a day", rest: "match" },
    ],
    [
      { perDay: 1, isAtLeast: false },
      { amount: "1 trace a day", rest: "matches" },
    ],
    [
      { perDay: 0.3, isAtLeast: false },
      { amount: "Under 1 trace a day", rest: "matches" },
    ],
    [
      { perDay: 0, isAtLeast: false },
      { amount: "No traces", rest: "match" },
    ],
    ["counting" as const, { rest: "Counting traces" }],
    [undefined, { rest: "Langy changed the query" }],
  ])("words %j", (matched, words) => {
    expect(matchedWordsOf({ matched, level: "trace" })).toEqual(words);
  });
});

describe("MONITOR_CONDITION_EXAMPLES", () => {
  const examples = (
    ["trace", "conversation"] as const satisfies readonly MonitorQueryItem[]
  ).flatMap((item) => MONITOR_CONDITION_EXAMPLES[item].map(({ text }) => ({ item, text })));

  /** @scenario "Every condition Langy is shown reads back in words" */
  it.each(examples)("says $text in words for a $item", ({ item, text }) => {
    // the kind only names a condition without words, so any one does here
    const { kind } = recogniseMonitorCondition({ kind: "column", name: text });
    const words = conditionWords({ text, kind });
    expect(words).toBeDefined();
    expect(isFieldInScope({ key: words?.field ?? "", scope: item })).toBe(true);
  });
});
