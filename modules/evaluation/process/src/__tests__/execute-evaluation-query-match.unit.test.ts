/**
 * @vitest-environment node
 * A trace-level monitor's stored match plan deciding which settled traces it judges. ADR-239.
 */
import type { LangWatchQLExpression, LangWatchQLSelection } from "@langwatch/analytics-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { EvaluationRunData } from "@langwatch/evaluation-contract";
import { deriveMonitorMatchPlan, type MonitorMatchPlan } from "@langwatch/monitor-contract";
import type {
  TraceApi,
  TraceQueryEvaluationRun,
  TraceQuerySpanRow,
  TraceSummaryData,
} from "@langwatch/trace-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import { EvaluationQueryMatchService } from "../features/execution/services/evaluation-query-match.service.ts";
import { QUERY_MATCH_SKIP } from "../rules/evaluation-query-match.rules.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
  buildMonitor,
} from "./support/evaluation-execution.fixtures.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const column = (name: string): LangWatchQLExpression => ({ kind: "column", name });
const literal = (value: string): LangWatchQLExpression => ({ kind: "literal", value });
const call = (name: string, ...args: LangWatchQLExpression[]): LangWatchQLExpression => ({
  kind: "call",
  name,
  arguments: args,
});
const traceIdIn = (view: string, conditions: LangWatchQLExpression[]): LangWatchQLExpression =>
  call("in", column("TraceId"), {
    kind: "subquery",
    view,
    columns: ["TraceId"],
    conditions: conditions.map((expression) => ({ text: "", expression })),
  });

const CHANNEL_WEB = call(
  "equals",
  call("arrayElement", column("Attributes"), literal("metadata.channel")),
  literal("web"),
);
const MODEL_LUNA = call("has", column("Models"), literal("gpt-6-luna"));
const SPAN_REFUND = traceIdIn("spans", [
  call("equals", column("SpanName"), literal("issue_refund")),
]);
const LABELLED_REFUND = traceIdIn("evaluations", [
  call("equals", column("EvaluatorId"), literal("monitor-a")),
  call("equals", column("Label"), literal("refund")),
]);

function planOf(
  conditions: LangWatchQLExpression[],
  selections: LangWatchQLSelection[] = [],
): MonitorMatchPlan {
  return deriveMonitorMatchPlan({
    level: "trace",
    conditions: conditions.map((expression) => ({ text: "", expression })),
    selections,
    endRule: null,
    endConditions: [],
  });
}

/** Preconditions the arriving trace never meets: the fixture's trace has no input. */
const REFUSING_PRECONDITIONS = [{ field: "input", rule: "contains", value: "hello" }];

function queryMonitor(input: {
  plan: MonitorMatchPlan;
  level?: "trace" | "thread";
  sample?: number;
  query?: string | null;
}) {
  return buildMonitor({
    query: input.query === undefined ? "FROM traces WHERE ..." : input.query,
    matchPlan: input.plan,
    level: input.level ?? "trace",
    sample: input.sample ?? 1,
    preconditions: REFUSING_PRECONDITIONS,
  });
}

const SUMMARY: TraceSummaryData = {
  traceId: "trace-evaluation-test",
  traceName: "checkout",
  spanCount: 1,
  totalDurationMs: 100,
  computedIOSchemaVersion: "2025-12-18",
  computedInput: null,
  computedOutput: null,
  timeToFirstTokenMs: null,
  timeToLastTokenMs: null,
  tokensPerSecond: null,
  containsErrorStatus: false,
  containsOKStatus: true,
  errorMessage: null,
  models: [],
  totalCost: null,
  nonBilledCost: null,
  totalPromptTokenCount: null,
  totalCompletionTokenCount: null,
  rootSpanType: null,
  topicId: null,
  subTopicId: null,
  selectedPromptId: null,
  selectedPromptSpanId: null,
  selectedPromptStartTimeMs: null,
  lastUsedPromptId: null,
  lastUsedPromptVersionNumber: null,
  lastUsedPromptVersionId: null,
  lastUsedPromptSpanId: null,
  lastUsedPromptStartTimeMs: null,
  annotationIds: [],
  outputFromRootSpan: false,
  outputSpanEndTimeMs: 0,
  blockedByGuardrail: false,
  containsAi: false,
  containsPrompt: false,
  tokensEstimated: false,
  LastEventOccurredAt: 0,
  occurredAt: 0,
  createdAt: 0,
  updatedAt: 0,
  attributes: {},
};

/** The trace reads the plan makes, with a matcher that answers the way the test says. */
function matchHarness(
  input: {
    flag?: boolean | Error;
    summary?: TraceSummaryData | null;
    spans?: TraceQuerySpanRow[];
    runs?: Pick<EvaluationRunData, "evaluatorId" | "label">[];
    matches?: (input: {
      query: string;
      spans: TraceQuerySpanRow[] | null;
      evaluations: TraceQueryEvaluationRun[] | null;
    }) => boolean;
  } = {},
) {
  const traces = {
    findSummary: vi.fn<TraceApi["findSummary"]>(async () =>
      input.summary === undefined ? SUMMARY : input.summary,
    ),
    getEvaluationMatchSpans: vi.fn<TraceApi["getEvaluationMatchSpans"]>(
      async () => input.spans ?? [],
    ),
    matchesFilterQuery: vi.fn<TraceApi["matchesFilterQuery"]>((call) =>
      (input.matches ?? (() => true))({
        query: call.query,
        spans: call.spans ?? null,
        evaluations: call.evaluations,
      }),
    ),
  };
  const runs = {
    findByTraceId: vi.fn(async () => (input.runs ?? []) as EvaluationRunData[]),
  };
  const authz: Pick<AuthzApi, "authorizeInternal"> = {
    authorizeInternal: vi.fn(
      async () => ({}) as Awaited<ReturnType<AuthzApi["authorizeInternal"]>>,
    ),
  };
  const flag = input.flag ?? true;
  const queryMatch = EvaluationQueryMatchService.create({
    flags: {
      isEnabled: vi.fn(async () => {
        if (flag instanceof Error) throw flag;
        return flag;
      }),
    },
    projects: { findOrganizationId: async () => "organization-test" },
    traces,
    runs,
    authz,
  });
  return { traces, runs, queryMatch };
}

async function prepare(input: {
  monitor: ReturnType<typeof buildMonitor>;
  harness: ReturnType<typeof matchHarness>;
  attempt?: number;
  traceId?: string;
}) {
  const deps = {
    ...buildExecutionDeps({ monitor: input.monitor }),
    queryMatch: input.harness.queryMatch,
  };
  const events = await EvaluationExecutionIntentService.create(deps).handle(
    buildExecuteCommand({
      attempt: input.attempt ?? 2,
      ...(input.traceId ? { traceId: input.traceId } : {}),
    }),
  );
  return { deps, events };
}

const skippedBecause = (details: string) => [
  expect.objectContaining({
    type: "lw.evaluation.reported",
    data: expect.objectContaining({ status: "skipped", details }),
  }),
];
const PRECONDITIONS_UNMET = expect.objectContaining({
  type: "lw.evaluation.reported",
  data: expect.objectContaining({ status: "skipped" }),
});

describe("a trace-level monitor with a stored match plan", () => {
  describe("when the settled trace meets the plan", () => {
    /** @scenario "A trace that meets every condition of the plan is judged" */
    /** @scenario "The plan decides instead of the preconditions" */
    it("judges it, though its old preconditions would refuse the trace", async () => {
      const harness = matchHarness();

      const { deps } = await prepare({
        monitor: queryMonitor({ plan: planOf([CHANNEL_WEB, MODEL_LUNA]) }),
        harness,
      });

      expect(harness.traces.matchesFilterQuery).toHaveBeenCalledWith(
        expect.objectContaining({
          query: '(trace.attribute.metadata.channel:"web") AND (model:"gpt-6-luna")',
          foldState: SUMMARY,
        }),
      );
      expect(deps.evaluations.executeForTrace).toHaveBeenCalledTimes(1);
    });
  });

  /** @scenario "A trace that misses a condition of the plan is not judged" */
  it("drops a trace that misses a condition and records no result", async () => {
    const harness = matchHarness({ matches: ({ query }) => !query.includes("gpt-6-luna") });

    const { deps, events } = await prepare({
      monitor: queryMonitor({ plan: planOf([CHANNEL_WEB, MODEL_LUNA]) }),
      harness,
    });

    expect(events).toEqual(skippedBecause(QUERY_MATCH_SKIP.noMatch));
    expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
  });

  describe("when the plan does not decide", () => {
    /** @scenario "Without the flag the preconditions decide" */
    it("leaves the preconditions in charge without the flag and reads no summary", async () => {
      const harness = matchHarness({ flag: false });

      const { deps, events } = await prepare({
        monitor: queryMonitor({ plan: planOf([CHANNEL_WEB]) }),
        harness,
      });

      expect(events).toEqual([PRECONDITIONS_UNMET]);
      expect(harness.traces.findSummary).not.toHaveBeenCalled();
      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
    });

    /** @scenario "A flag that cannot be read leaves the preconditions in charge" */
    it("reads an unreadable flag as off", async () => {
      const harness = matchHarness({ flag: new Error("flag store down") });

      const { events } = await prepare({
        monitor: queryMonitor({ plan: planOf([CHANNEL_WEB]) }),
        harness,
      });

      expect(events).toEqual([PRECONDITIONS_UNMET]);
      expect(harness.traces.findSummary).not.toHaveBeenCalled();
    });

    /** @scenario "A monitor without a query runs on its preconditions" */
    it("runs a monitor with no query on its preconditions", async () => {
      const harness = matchHarness();

      const { events } = await prepare({
        monitor: queryMonitor({ plan: planOf([CHANNEL_WEB]), query: null }),
        harness,
      });

      expect(events).toEqual([PRECONDITIONS_UNMET]);
      expect(harness.traces.findSummary).not.toHaveBeenCalled();
    });

    /** @scenario "A conversation-level monitor keeps its own path" */
    it("runs a conversation-level monitor on its preconditions", async () => {
      const harness = matchHarness();

      const { events } = await prepare({
        monitor: queryMonitor({ plan: planOf([CHANNEL_WEB]), level: "thread" }),
        harness,
      });

      expect(events).toEqual([PRECONDITIONS_UNMET]);
      expect(harness.traces.findSummary).not.toHaveBeenCalled();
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

    /** @scenario "A plan without span conditions reads no span names" */
    it("reads no spans and no results for a summary-only plan", async () => {
      const harness = matchHarness();

      await prepare({ monitor: queryMonitor({ plan: planOf([CHANNEL_WEB]) }), harness });

      expect(harness.traces.getEvaluationMatchSpans).not.toHaveBeenCalled();
      expect(harness.runs.findByTraceId).not.toHaveBeenCalled();
    });

    const labelledByA = ({ evaluations }: { evaluations: TraceQueryEvaluationRun[] | null }) =>
      evaluations?.some((run) => run.evaluatorId === "monitor-a" && run.label === "refund") ??
      false;

    /** @scenario "A condition on another evaluation's result reads the trace's own results" */
    it("reads the trace's own results and judges it", async () => {
      const harness = matchHarness({
        runs: [{ evaluatorId: "monitor-a", label: "refund" }],
        matches: labelledByA,
      });

      const { deps } = await prepare({
        monitor: queryMonitor({ plan: planOf([LABELLED_REFUND]) }),
        harness,
      });

      expect(harness.runs.findByTraceId).toHaveBeenCalledWith(
        expect.objectContaining({ traceId: "trace-evaluation-test" }),
      );
      expect(harness.traces.matchesFilterQuery).toHaveBeenCalledWith(
        expect.objectContaining({ query: '((evaluator:"monitor-a" AND evaluatorLabel:"refund"))' }),
      );
      expect(deps.evaluations.executeForTrace).toHaveBeenCalledTimes(1);
    });

    /** @scenario "A result of another evaluator with the same label does not count" */
    it("drops a trace another evaluator gave the label", async () => {
      const harness = matchHarness({
        runs: [{ evaluatorId: "monitor-b", label: "refund" }],
        matches: labelledByA,
      });

      const { events } = await prepare({
        monitor: queryMonitor({ plan: planOf([LABELLED_REFUND]) }),
        harness,
      });

      expect(events).toEqual(skippedBecause(QUERY_MATCH_SKIP.noMatch));
    });
  });

  describe("when the plan cannot run on the arriving trace", () => {
    /** @scenario "A plan that needs the micro-batch judges nothing on the arriving trace" */
    it("drops it for the micro-batch and reads no summary", async () => {
      const harness = matchHarness();
      const textSearch = call(
        "greater",
        call("positionCaseInsensitive", column("CapturedInput"), literal("refund")),
        { kind: "literal", value: 0 },
      );

      const { events } = await prepare({
        monitor: queryMonitor({ plan: planOf([textSearch]) }),
        harness,
      });

      expect(events).toEqual(skippedBecause(QUERY_MATCH_SKIP.microbatch));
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

    /** @scenario "A plan without variables keeps the evaluator's own mappings" */
    it("keeps the monitor's own mappings when the query names no variable", async () => {
      const harness = matchHarness();
      const own = { mapping: { input: { source: "output" } }, expansions: [] };
      const monitor = buildMonitor({
        query: "FROM traces WHERE ...",
        matchPlan: planOf([CHANNEL_WEB]),
        mappings: own,
        preconditions: REFUSING_PRECONDITIONS,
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
