/**
 * @vitest-environment node
 * The upgrade's every-trace query judges what empty preconditions judge, and each precondition
 * the move leaves has a trace an exact filter decides differently. ADR-271.
 */
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import { MONITOR_MOVED_QUERY, queryRunsAsPreconditions } from "@langwatch/monitor-contract";
import type { TraceApi, TraceSummaryData } from "@langwatch/trace-contract";
import { traceFilterQueryMatcher } from "@langwatch/trace-process/testing";
import { describe, expect, it, vi } from "vitest";

import { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import { EvaluationPreconditionService } from "../features/execution/services/evaluation-precondition.service.ts";
import { EvaluationQueryMatchService } from "../features/execution/services/evaluation-query-match.service.ts";
import { arrivingTracePlan } from "../rules/evaluation-query-match.rules.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
  buildMonitor,
} from "./support/evaluation-execution.fixtures.ts";
import { SUMMARY, planOf } from "./support/evaluation-query-match.fixtures.ts";

const matcher = traceFilterQueryMatcher();
const preconditions = EvaluationPreconditionService.create();
const EVERY_TRACE_PLAN = planOf([]);

type SettledTrace = Readonly<{
  summary: Partial<TraceSummaryData>;
  data: Partial<ExecuteEvaluationCommandData>;
}>;

/** Fold states the arriving trace can settle into, each with the command fields it sends. */
const FOLD_STATES: readonly SettledTrace[] = [
  { summary: {}, data: {} },
  {
    summary: { computedInput: "refund please", computedOutput: "done" },
    data: { computedInput: "refund please", computedOutput: "done" },
  },
  { summary: { computedInput: "", computedOutput: null }, data: { computedInput: "" } },
  {
    summary: { containsErrorStatus: true, containsOKStatus: false, errorMessage: "boom" },
    data: { hasError: true },
  },
  {
    summary: {
      attributes: {
        "langwatch.user_id": "alice",
        "langwatch.thread_id": "thread-1",
        "langwatch.customer_id": "customer-1",
        "metadata.channel": "web",
      },
    },
    data: {
      userId: "alice",
      threadId: "thread-1",
      customerId: "customer-1",
      customMetadata: { channel: "web" },
    },
  },
  {
    summary: { attributes: { "langwatch.labels": '["refund","vip"]' } },
    data: { labels: ["refund", "vip"] },
  },
  {
    summary: { spanCount: 7, models: ["gpt-6-luna"], containsAi: true },
    data: { spanModels: ["gpt-6-luna"], spanTypes: ["llm", "tool"] },
  },
  {
    summary: { attributes: { "langwatch.origin": "simulation" } },
    data: { origin: "simulation" },
  },
  { summary: { topicId: "topic-1", subTopicId: "subtopic-1" }, data: { topicId: "topic-1" } },
  { summary: { blockedByGuardrail: true, rootSpanType: "agent" }, data: {} },
];

/** Every fold state under many trace ids, so a sample of one half keeps some and drops some. */
const TRACES = Array.from({ length: 40 }, (_, index) => ({
  traceId: `trace-move-${index}`,
  ...FOLD_STATES[index % FOLD_STATES.length]!,
}));

function monitorWith(input: { moved: boolean }) {
  return buildMonitor({
    executionMode: "ON_MESSAGE",
    preconditions: [],
    sample: 0.5,
    mappings: {
      mapping: { question: { source: "input" }, answer: { source: "output" } },
      expansions: [],
    },
    ...(input.moved ? { query: MONITOR_MOVED_QUERY, matchPlan: EVERY_TRACE_PLAN } : {}),
  });
}

/** One trace prepared for a monitor, with trace's real filter evaluation behind the plan. */
async function prepareTrace(input: {
  monitor: ReturnType<typeof buildMonitor>;
  trace: (typeof TRACES)[number];
  editorFlag: boolean;
  /** The trace has not settled yet, so its summary cannot be found. */
  unsettled?: boolean;
}) {
  const { monitor, trace, editorFlag } = input;
  const foldState = input.unsettled
    ? null
    : { ...SUMMARY, ...trace.summary, traceId: trace.traceId };
  const traces = {
    findSummary: vi.fn<TraceApi["findSummary"]>(async () => foldState),
    getEvaluationMatchSpans: vi.fn<TraceApi["getEvaluationMatchSpans"]>(async () => ({
      spans: [],
      complete: true,
    })),
    matchesFilterQuery: vi.fn(matcher.matchesFilterQuery),
  };
  const queryMatch = EvaluationQueryMatchService.create({
    flags: { isEnabled: async () => editorFlag },
    projects: { findOrganizationId: async () => "organization-test" },
    traces,
  });
  const deps = { ...buildExecutionDeps({ monitor }), queryMatch };
  const events = await EvaluationExecutionIntentService.create(deps).handle(
    buildExecuteCommand({ attempt: 1, traceId: trace.traceId, ...trace.data }),
  );
  const [run] = deps.evaluations.executeForTrace.mock.calls.map(([call]) => call);
  return {
    ready: run !== undefined,
    run: run ?? null,
    // An event's own id and write time differ per run; everything it says must not.
    events: events.map(({ id: _id, createdAt: _createdAt, ...event }) => event),
    matcherCalls: traces.matchesFilterQuery.mock.calls.length,
    summaryReads: traces.findSummary.mock.calls.length,
  };
}

describe("the every-trace query the upgrade moves to", () => {
  /** @scenario "The every-trace query the upgrade moves to judges what empty preconditions judge" */
  it("runs as its preconditions, its filter empty and its own mappings kept", () => {
    const moved = monitorWith({ moved: true });
    const plan = arrivingTracePlan(EVERY_TRACE_PLAN);

    expect(queryRunsAsPreconditions(moved)).toBe(true);
    expect(plan).toEqual({ kind: "streaming", filter: "", readsSpans: false, mappings: null });
  });

  /** @scenario "The every-trace query the upgrade moves to judges what empty preconditions judge" */
  it.each(FOLD_STATES.map((state, index) => ({ index, state })))(
    "matches fold state $index exactly when empty preconditions do",
    ({ state }) => {
      const plan = arrivingTracePlan(EVERY_TRACE_PLAN);
      if (plan.kind !== "streaming") throw new Error("the every-trace plan streams");
      const data = buildExecuteCommand(state.data).data;

      const byPreconditions = preconditions.areMet({
        data,
        preconditions: [],
        spans: [],
        events: null,
      });
      const byQuery = matcher.matchesFilterQuery({
        query: plan.filter,
        foldState: { ...SUMMARY, ...state.summary },
        evaluations: null,
        events: null,
        spans: null,
      });

      expect(byQuery).toBe(byPreconditions);
      expect(byQuery).toBe(true);
    },
  );

  describe.each([true, false])("given release_online_evaluations_editor is %s", (editorFlag) => {
    /** @scenario "The every-trace query the upgrade moves to judges what empty preconditions judge" */
    it("prepares every settled trace the same way the empty preconditions did", async () => {
      const decisions = await Promise.all(
        TRACES.map(async (trace) => ({
          traceId: trace.traceId,
          before: await prepareTrace({ monitor: monitorWith({ moved: false }), trace, editorFlag }),
          after: await prepareTrace({ monitor: monitorWith({ moved: true }), trace, editorFlag }),
        })),
      );

      for (const { traceId, before, after } of decisions) {
        expect({ traceId, run: after.run, events: after.events }).toEqual({
          traceId,
          run: before.run,
          events: before.events,
        });
      }
      const ready = decisions.filter(({ after }) => after.ready);
      expect(ready[0]?.after.run?.mappings).toEqual({
        mapping: { question: { source: "input" }, answer: { source: "output" } },
        expansions: [],
      });
      expect(ready.length).toBeGreaterThan(0);
      expect(ready.length).toBeLessThan(decisions.length);
      // The every-trace plan decides before any trace read; the fold-state proof covers its filter.
      expect(decisions.every(({ after }) => after.matcherCalls + after.summaryReads === 0)).toBe(
        true,
      );
    });
  });
});

describe("given a trace whose summary is not readable yet", () => {
  /** @scenario "A plan that judges every trace judges a trace whose summary is not readable yet" */
  it("is judged by the moved query as by empty preconditions, reading no summary", async () => {
    const results = await Promise.all(
      TRACES.map(async (candidate) => ({
        before: await prepareTrace({
          monitor: monitorWith({ moved: false }),
          trace: candidate,
          editorFlag: true,
          unsettled: true,
        }),
        after: await prepareTrace({
          monitor: monitorWith({ moved: true }),
          trace: candidate,
          editorFlag: true,
          unsettled: true,
        }),
      })),
    );

    for (const { before: old, after } of results) {
      expect({ run: after.run, events: after.events }).toEqual({
        run: old.run,
        events: old.events,
      });
      expect(after.summaryReads).toBe(0);
    }
    expect(results.some(({ after }) => after.ready)).toBe(true);
  });
});

describe("a precondition the move leaves", () => {
  const decide = (input: { preconditions: unknown; filter: string; trace: SettledTrace }) => ({
    byPreconditions: preconditions.areMet({
      data: buildExecuteCommand(input.trace.data).data,
      preconditions: input.preconditions,
      spans: [],
      events: null,
    }),
    byFilter: matcher.matchesFilterQuery({
      query: input.filter,
      foldState: { ...SUMMARY, ...input.trace.summary },
      evaluations: null,
      events: null,
      spans: null,
    }),
  });

  /** @scenario "Each precondition the move leaves has a trace its closest filter decides differently" */
  it.each([
    {
      reason: "case_insensitive_match",
      preconditions: [{ field: "metadata.user_id", rule: "is", value: "Alice" }],
      filter: 'user:"Alice"',
      trace: {
        summary: { attributes: { "langwatch.user_id": "alice" } },
        data: { userId: "alice" },
      },
    },
    {
      reason: "regex_match",
      preconditions: [{ field: "input", rule: "matches_regex", value: "^refund" }],
      filter: "",
      trace: { summary: { computedInput: "a refund" }, data: { computedInput: "a refund" } },
    },
    {
      reason: "field_without_query_form",
      preconditions: [{ field: "input", rule: "contains", value: "refund" }],
      filter: "",
      trace: { summary: { computedInput: "hello" }, data: { computedInput: "hello" } },
    },
    {
      reason: "preconditions_unreadable",
      preconditions: {},
      filter: "",
      trace: { summary: {}, data: {} },
    },
  ])(
    "finds a trace that $reason decides differently",
    ({ preconditions: rules, filter, trace }) => {
      const { byPreconditions, byFilter } = decide({ preconditions: rules, filter, trace });

      expect(byFilter).not.toBe(byPreconditions);
    },
  );
});
