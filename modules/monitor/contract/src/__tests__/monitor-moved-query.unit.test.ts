/** @see modules/monitor/specs/monitor-query.feature */
import { describe, expect, it } from "vitest";

import {
  MONITOR_MOVED_CONVERSATION_QUERY,
  MONITOR_MOVED_QUERY,
  queryRunsAsPreconditions,
} from "../monitor-move.ts";

const moved: Parameters<typeof queryRunsAsPreconditions>[0] = {
  level: "trace",
  executionMode: "ON_MESSAGE",
  preconditions: [],
  query: MONITOR_MOVED_QUERY,
  dailyCapUsd: null,
  endRule: null,
  schedule: null,
};
const movedConversation: Parameters<typeof queryRunsAsPreconditions>[0] = {
  ...moved,
  level: "thread",
  query: MONITOR_MOVED_CONVERSATION_QUERY,
  threadIdleTimeout: 1_800,
  endRule: { onEndedAttribute: false, alsoEndsWhen: null, quietMinutes: 30 },
};

describe("queryRunsAsPreconditions", () => {
  it("answers yes for the move's query, whatever the preconditions it kept", () => {
    expect(queryRunsAsPreconditions(moved)).toBe(true);
    expect(
      queryRunsAsPreconditions({
        ...moved,
        preconditions: [{ field: "input", rule: "contains", value: "x" }],
      }),
    ).toBe(true);
    expect(queryRunsAsPreconditions(movedConversation)).toBe(true);
  });

  it("answers no for another query or a setting the editor writes", () => {
    expect(queryRunsAsPreconditions({ ...moved, query: null })).toBe(false);
    expect(queryRunsAsPreconditions({ ...moved, query: `${MONITOR_MOVED_QUERY}\nWHERE x` })).toBe(
      false,
    );
    expect(queryRunsAsPreconditions({ ...moved, dailyCapUsd: 5 })).toBe(false);
    expect(queryRunsAsPreconditions({ ...moved, level: "thread" })).toBe(false);
    expect(queryRunsAsPreconditions({ ...moved, executionMode: "AS_GUARDRAIL" })).toBe(false);
  });

  it("answers no for a conversation whose end is no longer its idle timeout", () => {
    expect(queryRunsAsPreconditions({ ...movedConversation, threadIdleTimeout: 3_600 })).toBe(
      false,
    );
    expect(
      queryRunsAsPreconditions({
        ...movedConversation,
        endRule: { onEndedAttribute: true, alsoEndsWhen: null, quietMinutes: 30 },
      }),
    ).toBe(false);
  });
});
