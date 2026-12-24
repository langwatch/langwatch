/**
 * The precondition that holds the old path back from an evaluation whose query it cannot judge.
 * @see modules/monitor/specs/monitor-move-to-queries.feature
 */
import {
  findPreconditionProblems,
  matchesPreconditions,
  PRECONDITION_FIELD_RULES,
  type PreconditionTraceData,
} from "@langwatch/analytics-contract";
import { describe, expect, it } from "vitest";

import {
  MONITOR_MOVED_QUERY,
  type MonitorQueryFields,
  preconditionsToStore,
  QUERY_ONLY_PRECONDITION,
  withoutQueryOnlyPrecondition,
} from "../monitor-move.ts";

const EDITOR_QUERY = "SELECT TraceId FROM traces WHERE TraceName = 'checkout'";
const ORIGIN_IS_APPLICATION = { field: "traces.origin", rule: "is", value: "application" };

const TRACES: PreconditionTraceData[] = [
  {},
  { hasError: true },
  { hasError: false, input: "query_only", output: "query_only", origin: "query_only" },
  { hasError: null, labels: ["query_only"], customMetadata: { error: "query_only" } },
];

type StoredMonitor = MonitorQueryFields;

function editorMonitor(overrides: Partial<StoredMonitor> = {}): StoredMonitor {
  return {
    level: "trace",
    executionMode: "ON_MESSAGE",
    preconditions: [],
    query: EDITOR_QUERY,
    ...overrides,
  };
}

describe("the query-only precondition", () => {
  /** @scenario "An evaluation written with a query judges nothing on the old path" */
  it("is a field and rule the old path offers", () => {
    expect(PRECONDITION_FIELD_RULES["traces.error"]).toContain(QUERY_ONLY_PRECONDITION.rule);
    // A problem here would report a skip on every trace, where the mark drops it quietly.
    expect(findPreconditionProblems([QUERY_ONLY_PRECONDITION])).toEqual([]);
  });

  /** @scenario "An evaluation written with a query judges nothing on the old path" */
  it.each(TRACES)("matches no trace on the old path's matcher (%j)", (traceData) => {
    expect(matchesPreconditions({ traceData, preconditions: [QUERY_ONLY_PRECONDITION] })).toBe(
      false,
    );
    expect(
      matchesPreconditions({
        traceData,
        preconditions: preconditionsToStore(editorMonitor()) as never,
      }),
    ).toBe(false);
  });

  /** @scenario "An evaluation written with a query judges nothing on the old path" */
  it("is stored once beside the conditions a write names, and never shown", () => {
    const stored = preconditionsToStore(
      editorMonitor({ preconditions: [ORIGIN_IS_APPLICATION] }),
    ) as StoredMonitor["preconditions"];
    expect(stored).toEqual([ORIGIN_IS_APPLICATION, QUERY_ONLY_PRECONDITION]);
    expect(preconditionsToStore(editorMonitor({ preconditions: stored }))).toEqual(stored);
    expect(withoutQueryOnlyPrecondition(stored)).toEqual([ORIGIN_IS_APPLICATION]);
  });

  /** @scenario "An evaluation written with a query judges nothing on the old path" */
  it("is not stored without a query, or for the move's own mapping", () => {
    const withConditions = [ORIGIN_IS_APPLICATION];
    expect(preconditionsToStore(editorMonitor({ query: null }))).toEqual([]);
    expect(
      preconditionsToStore(
        editorMonitor({ query: MONITOR_MOVED_QUERY, preconditions: withConditions }),
      ),
    ).toEqual(withConditions);
    expect(
      preconditionsToStore(
        editorMonitor({
          query: null,
          preconditions: [ORIGIN_IS_APPLICATION, QUERY_ONLY_PRECONDITION],
        }),
      ),
    ).toEqual(withConditions);
  });
});
