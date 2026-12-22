/** @see modules/monitor/specs/monitor-query.feature */
import { describe, expect, it } from "vitest";

import { MONITOR_MOVED_QUERY, queryRunsAsPreconditions } from "../monitor-query.ts";

const moved: Parameters<typeof queryRunsAsPreconditions>[0] = {
  level: "trace",
  executionMode: "ON_MESSAGE",
  preconditions: [],
  query: MONITOR_MOVED_QUERY,
  dailyCapUsd: null,
  endRule: null,
  schedule: null,
};

describe("queryRunsAsPreconditions", () => {
  it("answers yes for the every-trace query of a trace-level online evaluation with empty preconditions", () => {
    expect(queryRunsAsPreconditions(moved)).toBe(true);
  });

  it("answers no for another query, a setting the editor writes, or preconditions that filter", () => {
    expect(queryRunsAsPreconditions({ ...moved, query: null })).toBe(false);
    expect(queryRunsAsPreconditions({ ...moved, query: `${MONITOR_MOVED_QUERY}\nWHERE x` })).toBe(
      false,
    );
    expect(queryRunsAsPreconditions({ ...moved, dailyCapUsd: 5 })).toBe(false);
    expect(queryRunsAsPreconditions({ ...moved, level: "thread" })).toBe(false);
    expect(queryRunsAsPreconditions({ ...moved, executionMode: "AS_GUARDRAIL" })).toBe(false);
    expect(
      queryRunsAsPreconditions({
        ...moved,
        preconditions: [{ field: "input", rule: "contains", value: "x" }] as never,
      }),
    ).toBe(false);
  });
});
