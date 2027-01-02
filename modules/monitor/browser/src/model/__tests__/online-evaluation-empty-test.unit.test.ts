import { describe, expect, it } from "vitest";

import { emptyTestWordsOf } from "../online-evaluation-empty-test.ts";

describe("emptyTestWordsOf", () => {
  /** @scenario "An empty Test it list says what would fill it" */
  it.each([
    [false, "Older traces do."],
    [true, "Other traces of the last 90 days do."],
  ])("given two picked dates %s, says %s", (isCustomRange, words) => {
    expect(emptyTestWordsOf({ widening: "range", noun: "traces", isCustomRange })).toEqual({
      words,
      action: "Show the last 90 days",
    });
  });
});
