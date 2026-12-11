// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * @see enterprise/modules/nurturing/specs/project-usage.feature
 */
import { describe, expect, it } from "vitest";

import {
  addCountedTrace,
  emptyTraceDay,
  storedAppliedEventIds,
  type NurturingCountedTrace,
  type NurturingTraceDay,
  traceCountsOf,
  traceDayKeyOf,
  traceDayOfKey,
} from "../nurturing-trace-day.rules.ts";

const AT = Date.UTC(2026, 10, 19, 12);

const span = (overrides: Partial<NurturingCountedTrace> = {}): NurturingCountedTrace => ({
  projectId: "project-1",
  kind: "trace",
  day: "2026-11-19",
  at: AT,
  ...overrides,
});

const failure = (overrides: Partial<NurturingCountedTrace> = {}): NurturingCountedTrace =>
  span({ kind: "failed", ...overrides });

const addAll = (traces: readonly NurturingCountedTrace[]) =>
  traces.reduce(addCountedTrace, emptyTraceDay());

describe("addCountedTrace()", () => {
  /** @scenario "A trace is its root span, counted on its project's day" */
  it("adds one trace per root span, keeping the newest time", () => {
    expect(addAll([span(), span({ at: AT + 1000 })])).toEqual({
      projectId: "project-1",
      day: "2026-11-19",
      traceCount: 2,
      errorCount: 0,
      lastTraceAt: AT + 1000,
      lastFailedTraceAt: null,
    });
  });

  /** @scenario "Traces arriving out of order count the same" */
  it("answers the same counts whatever order the traces arrive in", () => {
    const traces = [span({ at: AT + 2000 }), span({ at: AT })];

    expect(addAll(traces)).toEqual(addAll(traces.toReversed()));
  });

  /** @scenario "A failed trace is counted from trace's trace_failed fact" */
  it("adds one failed trace and its time to the day, leaving its traces as they were", () => {
    const traced = addAll([span({ at: AT + 4000 })]);

    expect(addCountedTrace(traced, failure({ at: AT + 2000 }))).toEqual({
      ...traced,
      errorCount: 1,
      lastFailedTraceAt: AT + 2000,
    });
  });
});

describe("traceDayKeyOf()", () => {
  /** @scenario "The spans and failures folds keep their own rows of a day, which the read sums" */
  it("keys a project's day, and reads the key back", () => {
    const key = traceDayKeyOf({ projectId: "project-1", day: "2026-11-19" });

    expect(traceDayOfKey(key)).toEqual({ projectId: "project-1", day: "2026-11-19" });
    expect(() => traceDayOfKey(JSON.stringify(["project-1"]))).toThrow(/not a trace-day key/);
  });
});

describe("traceCountsOf()", () => {
  const day = (overrides: Partial<NurturingTraceDay>): NurturingTraceDay => ({
    ...emptyTraceDay(),
    projectId: "project-1",
    traceCount: 1,
    lastTraceAt: AT,
    ...overrides,
  });

  /** @scenario "The organization's traits sum its projects' trace days" */
  it("sums the days after the window's start over every project", () => {
    const counts = traceCountsOf({
      windowStartDay: "2026-10-20",
      days: [
        day({ day: "2026-10-20", traceCount: 9 }),
        day({ day: "2026-11-18", traceCount: 2, errorCount: 1, lastFailedTraceAt: AT - 1 }),
        day({ projectId: "project-2", day: "2026-11-19", lastTraceAt: AT + 1 }),
        day({ day: "2026-11-19", traceCount: 0, lastTraceAt: null }),
      ],
    });

    expect(counts).toEqual({
      traceCount: 3,
      errorCount: 1,
      lastTraceAt: AT + 1,
      lastFailedTraceAt: AT - 1,
      activeDays: ["2026-11-18", "2026-11-19"],
    });
  });

  /** @scenario "A failure on the day after its trace's root span still counts" */
  it("counts a day with a failure but no trace, as an active day", () => {
    const counts = traceCountsOf({
      windowStartDay: "2026-10-20",
      days: [
        day({ day: "2026-11-18" }),
        day({
          day: "2026-11-19",
          traceCount: 0,
          lastTraceAt: null,
          errorCount: 1,
          lastFailedTraceAt: AT,
        }),
      ],
    });

    expect(counts).toMatchObject({
      traceCount: 1,
      errorCount: 1,
      lastFailedTraceAt: AT,
      activeDays: ["2026-11-18", "2026-11-19"],
    });
  });

  /** @scenario "The spans and failures folds keep their own rows of a day, which the read sums" */
  it("sums a day's spans row and failures row, counting the day active once", () => {
    const spans = day({ day: "2026-11-19", traceCount: 3, lastTraceAt: AT });
    const failures = day({
      day: "2026-11-19",
      traceCount: 0,
      lastTraceAt: null,
      errorCount: 2,
      lastFailedTraceAt: AT + 1,
    });

    expect(traceCountsOf({ windowStartDay: "2026-10-20", days: [spans, failures] })).toEqual({
      traceCount: 3,
      errorCount: 2,
      lastTraceAt: AT,
      lastFailedTraceAt: AT + 1,
      activeDays: ["2026-11-19"],
    });
  });

  it("answers no traces for no days", () => {
    expect(traceCountsOf({ days: [], windowStartDay: "2026-10-20" })).toEqual({
      traceCount: 0,
      errorCount: 0,
      lastTraceAt: null,
      lastFailedTraceAt: null,
      activeDays: [],
    });
  });
});

describe("storedAppliedEventIds", () => {
  it("keeps only the last delivery's ids for a spans row", () => {
    expect(
      storedAppliedEventIds({ source: "spans", stored: ["a"], applied: ["b", "c"], cap: 1 }),
    ).toEqual(["b", "c"]);
  });

  it("keeps each fact's id once for a failures row", () => {
    expect(
      storedAppliedEventIds({
        source: "failures",
        stored: ["a", "b"],
        applied: ["b", "c"],
        cap: 5,
      }),
    ).toEqual(["a", "b", "c"]);
  });

  it("keeps only a failures row's newest `cap` ids, a re-sent one moved last", () => {
    expect(
      storedAppliedEventIds({
        source: "failures",
        stored: ["a", "b", "c"],
        applied: ["d"],
        cap: 3,
      }),
    ).toEqual(["b", "c", "d"]);
    expect(
      storedAppliedEventIds({
        source: "failures",
        stored: ["a", "b", "c"],
        applied: ["a"],
        cap: 3,
      }),
    ).toEqual(["b", "c", "a"]);
  });

  /** @scenario "A trace whose id holds a NUL byte is still counted" */
  it.each(["spans", "failures"] as const)(
    "drops the NUL bytes a trace id put in a %s row's ids, which Postgres text refuses",
    (source) => {
      expect(
        storedAppliedEventIds({
          source,
          stored: [],
          applied: ["project-1:trace\u0000-1:span-1", "plain"],
          cap: 5,
        }),
      ).toEqual(["project-1:trace-1:span-1", "plain"]);
    },
  );
});
