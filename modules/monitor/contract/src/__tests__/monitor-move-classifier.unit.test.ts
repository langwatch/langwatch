/**
 * The move's classifier over monitor rows as a JSON dump of the Monitor table holds them.
 * @see modules/monitor/specs/monitor-move-to-queries.feature
 */
import { describe, expect, it } from "vitest";

import {
  classifyMonitorMove,
  MONITOR_MOVED_CONVERSATION_QUERY,
  MONITOR_MOVED_QUERY,
  monitorMoveRowSchema,
} from "../monitor-move.ts";

/** A row as `SELECT row_to_json(m) FROM "Monitor" m` prints it, dates as text, extra columns. */
const DUMPED_ROW = {
  id: "monitor_1",
  projectId: "project_1",
  name: "Answer relevance",
  checkType: "langevals/llm_boolean",
  level: "trace",
  executionMode: "ON_MESSAGE",
  enabled: true,
  preconditions: [],
  parameters: {},
  mappings: null,
  sample: 1,
  query: null,
  matchPlan: null,
  dailyCapUsd: null,
  endRule: null,
  schedule: null,
  createdAt: "2026-11-02T10:00:00.000Z",
  updatedAt: "2026-11-02T10:00:00.000Z",
};

const classify = (overrides: Record<string, unknown>) =>
  classifyMonitorMove(monitorMoveRowSchema.parse({ ...DUMPED_ROW, ...overrides }));

describe("classifyMonitorMove", () => {
  describe("given a dumped monitor row", () => {
    /** @scenario "The move's classifier decides from a dumped monitor row alone" */
    it("maps empty preconditions to the every-trace statement", () => {
      expect(classify({})).toEqual({
        outcome: "mapped",
        reason: null,
        statement: MONITOR_MOVED_QUERY,
        endRule: null,
        notes: [],
      });
    });

    /** @scenario "The move's classifier decides from a dumped monitor row alone" */
    /** @scenario "A trace-level evaluation keeps its preconditions under the every-trace query" */
    it("maps trace-level preconditions to the every-trace statement, keeping them", () => {
      const preconditions = [
        { field: "traces.origin", rule: "is", value: "application" },
        { field: "input", rule: "matches_regex", value: "^refund" },
      ];
      expect(classify({ preconditions })).toMatchObject({
        outcome: "mapped",
        statement: MONITOR_MOVED_QUERY,
        endRule: null,
      });
    });

    /** @scenario "A conversation-level evaluation gets the conversation statement and a quiet end" */
    it.each([
      [1, ["conversation_late_end", "conversation_end_by_time"]],
      [0.1, ["conversation_sample_subset", "conversation_late_end", "conversation_end_by_time"]],
    ])("maps a thread monitor at sample %s with notes %j", (sample, notes) => {
      expect(classify({ level: "thread", threadIdleTimeout: 300, sample })).toEqual({
        outcome: "mapped",
        reason: null,
        statement: MONITOR_MOVED_CONVERSATION_QUERY,
        endRule: { onEndedAttribute: false, alsoEndsWhen: null, quietMinutes: 5 },
        notes,
      });
    });

    /** @scenario "The move's classifier decides from a dumped monitor row alone" */
    it.each([
      [{ query: "SELECT TraceId\nFROM traces" }, "already_has_query", null],
      [{ executionMode: "AS_GUARDRAIL" }, "left", "not_online"],
      [{ level: "thread" }, "left", "conversation_idle_timeout_missing"],
      [{ level: "thread", threadIdleTimeout: 0 }, "left", "conversation_idle_timeout_missing"],
      [{ level: "thread", threadIdleTimeout: 90 }, "left", "conversation_idle_timeout_unsupported"],
      [
        { level: "thread", threadIdleTimeout: 8 * 24 * 3600 },
        "left",
        "conversation_idle_timeout_unsupported",
      ],
      [{ level: "batch" }, "left", "not_trace_level"],
      [{ preconditions: {} }, "left", "preconditions_unreadable"],
      [
        { preconditions: [{ field: "input", rule: "is_like", value: "^a" }] },
        "left",
        "preconditions_unreadable",
      ],
      [{ executionMode: "MANUALLY" }, "left", "not_online"],
      [{ dailyCapUsd: 5 }, "left", "query_settings_present"],
      [{ checkType: "langwatch/query" }, "left", "runs_query_engine"],
    ])("decides %j as %s (%s)", (overrides, outcome, reason) => {
      expect(classify(overrides)).toMatchObject({ outcome, reason });
    });
  });
});
