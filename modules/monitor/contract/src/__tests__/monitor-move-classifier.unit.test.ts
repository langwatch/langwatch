/**
 * The move's classifier over monitor rows as a JSON dump of the Monitor table holds them.
 * @see modules/monitor/specs/monitor-move-to-queries.feature
 */
import { describe, expect, it } from "vitest";

import { classifyMonitorMove, MONITOR_MOVED_QUERY, monitorMoveRowSchema } from "../monitor-move.ts";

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
      });
    });

    /** @scenario "The move's classifier decides from a dumped monitor row alone" */
    it.each([
      [{ query: "SELECT TraceId\nFROM traces" }, "already_has_query", null],
      [{ executionMode: "AS_GUARDRAIL" }, "left", "not_online"],
      [{ level: "thread" }, "left", "conversation_runtime_differs"],
      [{ preconditions: {} }, "left", "preconditions_unreadable"],
      [
        { preconditions: [{ field: "input", rule: "matches_regex", value: "^a" }] },
        "left",
        "regex_match",
      ],
      [{ dailyCapUsd: 5 }, "left", "query_settings_present"],
      [{ checkType: "langwatch/query" }, "left", "runs_query_engine"],
    ])("decides %j as %s (%s)", (overrides, outcome, reason) => {
      expect(classify(overrides)).toMatchObject({ outcome, reason });
    });
  });
});
