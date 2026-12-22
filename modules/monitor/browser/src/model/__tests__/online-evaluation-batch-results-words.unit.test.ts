/** @see modules/monitor/specs/online-evaluation-editor-batch-level.feature */
import { describe, expect, it } from "vitest";

import { judgedCountOf, resultsLevelOf } from "../online-evaluation-results-words.ts";

describe("resultsLevelOf", () => {
  /** @scenario "The Results tab counts a batch evaluation's items, never batches" */
  it("counts a batch over traces in traces and one over conversations in conversations", () => {
    const overTraces = resultsLevelOf({ level: "batch", query: "SELECT TraceId FROM traces" });
    const overConversations = resultsLevelOf({
      level: "batch",
      query: "SELECT TraceId, ConversationId FROM conversations",
    });

    expect(judgedCountOf({ value: 912, level: overTraces })).toBe("912 traces");
    expect(judgedCountOf({ value: 1, level: overConversations })).toBe("1 conversation");
    expect(judgedCountOf({ value: 3, level: "batch" })).toBe("3 traces");
    expect(resultsLevelOf({ level: "trace", query: null })).toBe("trace");
  });
});
