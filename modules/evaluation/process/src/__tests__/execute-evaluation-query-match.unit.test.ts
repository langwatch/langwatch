/**
 * @vitest-environment node
 * A trace-level monitor's stored match plan deciding which settled traces it judges. ADR-239.
 */
import {
  MONITOR_MOVED_QUERY,
  QUERY_ONLY_PRECONDITION,
  type MonitorMatchPlan,
} from "@langwatch/monitor-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import { QUERY_MATCH_SKIP } from "../rules/evaluation-query-match.rules.ts";
import { buildMonitor } from "./support/evaluation-execution.fixtures.ts";
import {
  CHANNEL_WEB,
  LABELLED_REFUND,
  MODEL_LUNA,
  PRECONDITIONS_UNMET,
  REFUSING_PRECONDITIONS,
  SPAN_REFUND,
  SUMMARY,
  call,
  column,
  literal,
  matchHarness,
  planOf,
  prepare,
  queryMonitor,
  skippedBecause,
} from "./support/evaluation-query-match.fixtures.ts";

/** A plan only the micro-batch can match, with one variable for the evaluator. */
const TEXT_SEARCH_PLAN = planOf(
  [
    call("greater", call("positionCaseInsensitive", column("CapturedInput"), literal("hello")), {
      kind: "literal",
      value: 0,
    }),
  ],
  [{ text: "CapturedInput", alias: "question", appFunction: null }],
);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a trace-level monitor with a stored match plan", () => {
  describe("when the settled trace meets the plan", () => {
    /** @scenario "A trace that meets every condition of the plan is judged" */
    /** @scenario "An editor-saved query is judged by its plan alone" */
    it("judges it when the preconditions are the empty list the editor saves", async () => {
      const harness = matchHarness();

      const { deps } = await prepare({
        monitor: queryMonitor({ plan: planOf([CHANNEL_WEB, MODEL_LUNA]), preconditions: [] }),
        harness,
      });

      expect(harness.traces.matchesFilterQuery).toHaveBeenCalledWith(
        expect.objectContaining({
          query: 'trace.attribute.metadata.channel:"web" AND model:"gpt-6-luna"',
          foldState: SUMMARY,
        }),
      );
      expect(deps.evaluations.executeForTrace).toHaveBeenCalledTimes(1);
    });

    /** @scenario "A query-only precondition holds back only the old path" */
    it.each([
      [true, true],
      [false, true],
      [true, false],
      [false, false],
    ])(
      "judges a match on its plan, and nothing on the old path (editor flag %s, preconditions after query %s)",
      async (flag, preconditionsAfterQuery) => {
        const harness = matchHarness({ flag });

        const { deps, events } = await prepare({
          monitor: queryMonitor({
            plan: planOf([CHANNEL_WEB, MODEL_LUNA]),
            preconditions: [QUERY_ONLY_PRECONDITION],
            preconditionsAfterQuery,
          }),
          harness,
        });

        expect({
          judged: deps.evaluations.executeForTrace.mock.calls.length,
          skipped: flag ? [] : events,
        }).toEqual({
          judged: flag ? 1 : 0,
          skipped: flag ? [] : skippedBecause(QUERY_MATCH_SKIP.editorOff),
        });
      },
    );

    /** @scenario "The stored preconditions still decide after the plan matches" */
    it.each([1, 2])(
      "drops a matched trace its preconditions refuse, as the old path did (attempt %i)",
      async (attempt) => {
        const matched = matchHarness();
        const byQuery = await prepare({
          monitor: queryMonitor({
            plan: planOf([CHANNEL_WEB]),
            preconditions: REFUSING_PRECONDITIONS,
          }),
          harness: matched,
          attempt,
        });
        const byPreconditions = await prepare({
          monitor: queryMonitor({
            plan: planOf([CHANNEL_WEB]),
            query: null,
            preconditions: REFUSING_PRECONDITIONS,
          }),
          harness: matchHarness(),
          attempt,
        });

        expect(matched.traces.matchesFilterQuery).toHaveBeenCalledTimes(1);
        expect(byQuery.deps.evaluations.executeForTrace).not.toHaveBeenCalled();
        const withoutIds = (events: typeof byQuery.events) =>
          events.map(({ id: _id, createdAt: _createdAt, ...event }) => event);
        expect(withoutIds(byQuery.events)).toEqual(withoutIds(byPreconditions.events));
      },
    );

    /** @scenario "An older query row keeps a match deciding alone" */
    it("judges a matched trace on a query row the move never marked, leftover preconditions aside", async () => {
      const { deps } = await prepare({
        monitor: queryMonitor({
          plan: planOf([CHANNEL_WEB]),
          preconditions: REFUSING_PRECONDITIONS,
          preconditionsAfterQuery: false,
        }),
        harness: matchHarness(),
      });

      expect(deps.evaluations.executeForTrace).toHaveBeenCalledTimes(1);
    });

    /** @scenario "The stored preconditions still decide after the plan matches" */
    it("checks the preconditions on a micro-batch match that carries variables", async () => {
      const textSearch = call(
        "greater",
        call("positionCaseInsensitive", column("CapturedInput"), literal("refund")),
        { kind: "literal", value: 0 },
      );
      const plan = planOf(
        [textSearch],
        [{ text: "CapturedInput", alias: "question", appFunction: null }],
      );
      const judged = async (preconditions: unknown) => {
        const { deps } = await prepare({
          monitor: queryMonitor({ plan, preconditions }),
          harness: matchHarness({ withMicrobatch: true }),
          overrides: { microbatch: { variables: { question: "hello?" } } },
        });
        return deps.evaluations.executeForTrace.mock.calls.length;
      };

      expect(plan.mode).toBe("microbatch");
      expect(await judged(REFUSING_PRECONDITIONS)).toBe(0);
      expect(await judged([])).toBe(1);
    });

    /** @scenario "A precondition no run can apply is reported after a match too" */
    it.each([
      ["on arrival", undefined],
      ["as a micro-batch match with variables", { variables: { question: "hello?" } }],
    ])("reports a skip naming a pattern that does not compile, %s", async (_when, microbatch) => {
      const { deps, events } = await prepare({
        monitor: queryMonitor({
          plan: microbatch ? TEXT_SEARCH_PLAN : planOf([CHANNEL_WEB]),
          preconditions: [{ field: "input", rule: "matches_regex", value: "([unclosed" }],
        }),
        harness: matchHarness({ withMicrobatch: microbatch !== undefined }),
        attempt: 1,
        ...(microbatch ? { overrides: { microbatch } } : {}),
      });

      expect(events).toEqual(skippedBecause(expect.stringContaining("Precondition 0")));
      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
    });

    /** @scenario "The stored preconditions still decide after the plan matches" */
    it("reads a queued run's input from the trace when its preconditions read it", async () => {
      const judged = async (value: string) => {
        const harness = matchHarness({
          withMicrobatch: true,
          summary: { ...SUMMARY, computedInput: "hello there" },
        });
        const { deps } = await prepare({
          monitor: queryMonitor({
            plan: TEXT_SEARCH_PLAN,
            preconditions: [{ field: "input", rule: "contains", value }],
          }),
          harness,
          overrides: { microbatch: { variables: { question: "hello there" } } },
        });
        return deps.evaluations.executeForTrace.mock.calls.length;
      };

      expect(await judged("hello")).toBe(1);
      expect(await judged("goodbye")).toBe(0);
    });
  });

  /** @scenario "A trace that misses a condition of the plan is not judged" */
  it("drops a trace that misses a condition and records no result", async () => {
    const harness = matchHarness({ matches: ({ query }) => !query.includes("gpt-6-luna") });

    const { deps, events } = await prepare({
      monitor: queryMonitor({ plan: planOf([CHANNEL_WEB, MODEL_LUNA]) }),
      harness,
      attempt: 1,
    });

    expect(events).toEqual([]);
    expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
  });

  it("ends a retry that misses a condition as skipped, so it stops retrying", async () => {
    const harness = matchHarness({ matches: ({ query }) => !query.includes("gpt-6-luna") });

    const { deps, events } = await prepare({
      monitor: queryMonitor({ plan: planOf([CHANNEL_WEB, MODEL_LUNA]) }),
      harness,
      attempt: 2,
    });

    expect(events).toEqual(skippedBecause(QUERY_MATCH_SKIP.noMatch));
    expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
  });

  describe("when the plan does not decide", () => {
    /** @scenario "Without the flag a monitor with a query judges nothing" */
    it("judges nothing without the flag, though its preconditions are empty", async () => {
      const harness = matchHarness({ flag: false });

      const { deps, events } = await prepare({
        monitor: { ...queryMonitor({ plan: planOf([CHANNEL_WEB]) }), preconditions: [] },
        harness,
        attempt: 1,
      });

      expect(events).toEqual([]);
      expect(deps.traces.getEvaluationSpans).not.toHaveBeenCalled();
      expect(harness.traces.findSummary).not.toHaveBeenCalled();
      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
    });

    /** @scenario "A query the upgrade moved from its preconditions runs on them without the flag" */
    it("runs the upgrade's every-trace query on its preconditions without the flag", async () => {
      const harness = matchHarness({ flag: false });

      const { deps } = await prepare({
        monitor: {
          ...queryMonitor({ plan: planOf([]), query: MONITOR_MOVED_QUERY }),
          executionMode: "ON_MESSAGE",
          preconditions: [],
        },
        harness,
        attempt: 1,
      });

      expect(deps.evaluations.executeForTrace).toHaveBeenCalledTimes(1);
      expect(harness.traces.findSummary).not.toHaveBeenCalled();
    });

    /** @scenario "A query the upgrade moved from its preconditions runs on them without the flag" */
    it("lets the preconditions of a moved evaluation refuse a trace without the flag", async () => {
      const { deps, events } = await prepare({
        monitor: {
          ...queryMonitor({
            plan: planOf([]),
            query: MONITOR_MOVED_QUERY,
            preconditions: REFUSING_PRECONDITIONS,
          }),
          executionMode: "ON_MESSAGE",
        },
        harness: matchHarness({ flag: false }),
      });

      expect(events).toEqual([PRECONDITIONS_UNMET]);
      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
    });

    /** @scenario "Without the flag a monitor with a query judges nothing" */
    it("judges nothing without the flag for an older query row its preconditions would pass", async () => {
      const { deps, events } = await prepare({
        monitor: queryMonitor({
          plan: planOf([CHANNEL_WEB]),
          preconditions: [{ field: "input", rule: "not_contains", value: "hello" }],
          preconditionsAfterQuery: false,
        }),
        harness: matchHarness({ flag: false }),
      });

      expect(events).toEqual(skippedBecause(QUERY_MATCH_SKIP.editorOff));
      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
    });

    /** @scenario "A query the upgrade moved from its preconditions runs on them without the flag" */
    it("still judges nothing without the flag for a query the editor wrote", async () => {
      const harness = matchHarness({ flag: false });

      const { deps, events } = await prepare({
        monitor: {
          ...queryMonitor({
            plan: planOf([CHANNEL_WEB]),
            query: MONITOR_MOVED_QUERY + "\nWHERE x",
          }),
          executionMode: "ON_MESSAGE",
          preconditions: [],
        },
        harness,
        attempt: 2,
      });

      expect(events).toEqual(skippedBecause(QUERY_MATCH_SKIP.editorOff));
      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
    });

    /** @scenario "A flag that cannot be read judges nothing for a monitor with a query" */
    it("reads an unreadable flag as off and judges nothing", async () => {
      const harness = matchHarness({ flag: new Error("flag store down") });

      const { deps, events } = await prepare({
        monitor: { ...queryMonitor({ plan: planOf([CHANNEL_WEB]) }), preconditions: [] },
        harness,
        attempt: 2,
      });

      expect(events).toEqual(skippedBecause(QUERY_MATCH_SKIP.editorOff));
      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
      expect(harness.traces.findSummary).not.toHaveBeenCalled();
    });

    /** @scenario "A monitor without a query runs on its preconditions" */
    it.each(["trace", "thread"] as const)("decides at %s level with no query", async (level) => {
      const harness = matchHarness();

      const { events } = await prepare({
        monitor: queryMonitor({
          plan: planOf([CHANNEL_WEB]),
          query: null,
          level,
          preconditions: REFUSING_PRECONDITIONS,
        }),
        harness,
      });

      expect(events).toEqual([PRECONDITIONS_UNMET]);
      expect(harness.traces.findSummary).not.toHaveBeenCalled();
    });

    /** @scenario "A conversation-level monitor keeps its own path" */
    it("runs a conversation-level monitor on its preconditions", async () => {
      const harness = matchHarness();

      const { events } = await prepare({
        monitor: queryMonitor({
          plan: planOf([CHANNEL_WEB]),
          level: "thread",
          preconditions: REFUSING_PRECONDITIONS,
        }),
        harness,
      });

      expect(events).toEqual([PRECONDITIONS_UNMET]);
      expect(harness.traces.findSummary).not.toHaveBeenCalled();
    });

    /** @scenario "Without the flag a conversation-level monitor with a query judges no conversation" */
    it("judges no conversation-level monitor with a query without the flag", async () => {
      const harness = matchHarness({ flag: false });

      const { deps, events } = await prepare({
        monitor: {
          ...queryMonitor({ plan: planOf([CHANNEL_WEB]), level: "thread" }),
          preconditions: [],
        },
        harness,
        attempt: 2,
      });

      expect(events).toEqual(skippedBecause(QUERY_MATCH_SKIP.editorOff));
      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
    });
  });

  describe("when the plan reads more than the summary", () => {
    /** @scenario "A span condition reads the span names of the matched trace" */
    it("reads the span names of that trace only and judges it", async () => {
      const spans = [{ name: "issue_refund", statusCode: 1, attributes: {} }];
      const harness = matchHarness({
        spans,
        matches: ({ spans: read }) => read?.some((span) => span.name === "issue_refund") ?? false,
      });

      const { deps } = await prepare({
        monitor: queryMonitor({ plan: planOf([SPAN_REFUND]) }),
        harness,
      });

      expect(harness.traces.getEvaluationMatchSpans).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: "project-evaluation-test",
          traceId: "trace-evaluation-test",
        }),
      );
      expect(deps.evaluations.executeForTrace).toHaveBeenCalledTimes(1);
    });

    /** @scenario "A trace too large to read whole is not judged on part of its spans" */
    it("drops a trace whose span read hit its row cap instead of matching part of it", async () => {
      const harness = matchHarness({
        spans: [{ name: "issue_refund", statusCode: 1, attributes: {} }],
        spansComplete: false,
      });

      const { deps, events } = await prepare({
        monitor: queryMonitor({ plan: planOf([SPAN_REFUND]) }),
        harness,
      });

      expect(events).toEqual(skippedBecause(QUERY_MATCH_SKIP.spansTruncated));
      expect(harness.traces.matchesFilterQuery).not.toHaveBeenCalled();
      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
    });

    /** @scenario "A plan without span conditions reads no span names" */
    it("reads no spans and no results for a summary-only plan", async () => {
      const harness = matchHarness();

      await prepare({ monitor: queryMonitor({ plan: planOf([CHANNEL_WEB]) }), harness });

      expect(harness.traces.getEvaluationMatchSpans).not.toHaveBeenCalled();
    });
  });

  describe("when the plan cannot run on the arriving trace", () => {
    const textSearch = call(
      "greater",
      call("positionCaseInsensitive", column("CapturedInput"), literal("refund")),
      { kind: "literal", value: 0 },
    );

    /** @scenario "A plan that needs the micro-batch judges nothing on the arriving trace" */
    it("leaves it to the micro-batch, recording nothing and reading no summary", async () => {
      const harness = matchHarness();

      const { deps, events } = await prepare({
        monitor: queryMonitor({ plan: planOf([textSearch]) }),
        harness,
        attempt: 1,
      });

      expect(events).toEqual([]);
      expect(harness.traces.findSummary).not.toHaveBeenCalled();
      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
    });

    it("ends a retry of a micro-batch plan as skipped, so the run stops retrying", async () => {
      const harness = matchHarness();

      const { events } = await prepare({
        monitor: queryMonitor({ plan: planOf([textSearch]) }),
        harness,
        attempt: 2,
      });

      expect(events).toEqual(skippedBecause(QUERY_MATCH_SKIP.microbatch));
    });

    /** @scenario "A condition on another monitor's result waits for the micro-batch" */
    it("drops a plan that reads another monitor's result for the micro-batch", async () => {
      const harness = matchHarness();

      const { events } = await prepare({
        monitor: queryMonitor({ plan: planOf([CHANNEL_WEB, LABELLED_REFUND]) }),
        harness,
        attempt: 1,
      });

      expect(events).toEqual([]);
      expect(harness.traces.findSummary).not.toHaveBeenCalled();
    });

    /** @scenario "A plan derived before the trace filters judges nothing until the monitor is saved again" */
    it("drops a plan stored without trace filters", async () => {
      const harness = matchHarness();
      const current = planOf([CHANNEL_WEB]);
      const stored: MonitorMatchPlan = {
        ...current,
        version: 1,
        conditions: current.conditions.map(({ filter: _filter, ...rest }) => rest),
      };

      const { events } = await prepare({ monitor: queryMonitor({ plan: stored }), harness });

      expect(events).toEqual(skippedBecause(QUERY_MATCH_SKIP.stale));
    });

    /** @scenario "A trace whose summary cannot be read is not judged" */
    it("drops a trace whose summary cannot be found", async () => {
      const harness = matchHarness({ summary: null });

      const { events } = await prepare({
        monitor: queryMonitor({ plan: planOf([CHANNEL_WEB]) }),
        harness,
      });

      expect(events).toEqual(skippedBecause(QUERY_MATCH_SKIP.noTrace));
      expect(harness.traces.matchesFilterQuery).not.toHaveBeenCalled();
    });
  });

  describe("when the evaluator's mappings are chosen", () => {
    /** @scenario "The query's variables fill the evaluator" */
    it("reads each variable from where the arriving trace has it", async () => {
      const harness = matchHarness();
      const plan = planOf(
        [CHANNEL_WEB],
        [
          { text: "CapturedInput AS question", alias: "question", appFunction: null },
          {
            text: "llm_readable_trace(TraceId) AS transcript",
            alias: "transcript",
            appFunction: "llm_readable_trace",
          },
        ],
      );

      const { deps } = await prepare({ monitor: queryMonitor({ plan }), harness });

      expect(deps.evaluations.executeForTrace.mock.calls[0]?.[0]).toMatchObject({
        mappings: {
          mapping: {
            question: { source: "input" },
            transcript: { source: "formatted_trace" },
          },
        },
      });
    });

    /** @scenario "A readable trace with a literal token budget is judged on arrival" */
    it("judges the arriving trace and hands the evaluator the digest's budget", async () => {
      const harness = matchHarness();
      const plan = planOf(
        [CHANNEL_WEB],
        [
          {
            text: "llm_readable_trace(TraceId, 8000) AS trace",
            alias: "trace",
            appFunction: "llm_readable_trace",
          },
        ],
      );

      expect(plan.mode).toBe("streaming");
      const { deps } = await prepare({ monitor: queryMonitor({ plan }), harness });

      expect(deps.evaluations.executeForTrace).toHaveBeenCalledTimes(1);
      expect(deps.evaluations.executeForTrace.mock.calls[0]?.[0]).toMatchObject({
        mappings: { mapping: { trace: { source: "formatted_trace", maxTokens: 8000 } } },
      });
    });

    /** @scenario "A plan without variables keeps the evaluator's own mappings" */
    it("keeps the monitor's own mappings when the query names no variable", async () => {
      const harness = matchHarness();
      const own = { mapping: { input: { source: "output" } }, expansions: [] };
      const monitor = buildMonitor({
        query: "FROM traces WHERE ...",
        matchPlan: planOf([CHANNEL_WEB]),
        mappings: own,
        preconditions: [],
      });

      const { deps } = await prepare({ monitor, harness });

      expect(deps.evaluations.executeForTrace.mock.calls[0]?.[0]).toMatchObject({ mappings: own });
    });
  });

  /** @scenario "Sampling is decided by the trace id before anything is read" */
  it("samples by the trace id the same way every time, and reads nothing when sampled out", async () => {
    const runs: { traceId: string; judged: boolean; summaryReads: number }[] = [];
    for (const traceId of Array.from({ length: 20 }, (_, index) => `trace-${index}`)) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const harness = matchHarness();
        const { deps } = await prepare({
          monitor: queryMonitor({ plan: planOf([CHANNEL_WEB]), sample: 0.5 }),
          harness,
          attempt: 1,
          traceId,
        });
        runs.push({
          traceId,
          judged: deps.evaluations.executeForTrace.mock.calls.length > 0,
          summaryReads: harness.traces.findSummary.mock.calls.length,
        });
      }
    }

    const judgedOf = (traceId: string) =>
      runs.filter((run) => run.traceId === traceId).map((run) => run.judged);
    expect(runs.map((run) => new Set(judgedOf(run.traceId)).size)).toEqual(runs.map(() => 1));
    expect(new Set(runs.map((run) => run.judged))).toEqual(new Set([true, false]));
    expect(runs.filter((run) => !run.judged).map((run) => run.summaryReads)).toEqual(
      runs.filter((run) => !run.judged).map(() => 0),
    );
  });
});
