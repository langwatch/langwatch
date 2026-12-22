/**
 * @vitest-environment node
 * The upgrade's every-trace and conversation statements, with the stored preconditions checked
 * after they match, judge what the preconditions judged on the path the monitor left. ADR-271.
 */
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import {
  classifyMonitorMove,
  deriveMonitorMatchPlan,
  MONITOR_MOVED_CONVERSATION_QUERY,
  MONITOR_MOVED_QUERY,
  queryRunsAsPreconditions,
} from "@langwatch/monitor-contract";
import type { TraceApi, TraceSummaryData } from "@langwatch/trace-contract";
import { traceFilterQueryMatcher } from "@langwatch/trace-process/testing";
import { describe, expect, it, vi } from "vitest";

import { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import { EvaluationPreconditionService } from "../features/execution/services/evaluation-precondition.service.ts";
import { EvaluationQueryMatchService } from "../features/execution/services/evaluation-query-match.service.ts";
import { arrivingTracePlan } from "../rules/evaluation-query-match.rules.ts";
import { isEvaluationSampled } from "../rules/evaluation-sampling.rules.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
  buildMonitor,
} from "./support/evaluation-execution.fixtures.ts";
import {
  SUMMARY,
  matchHarness,
  planOf,
  prepare,
} from "./support/evaluation-query-match.fixtures.ts";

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

/** A command's trace fields, in the shapes the stored preconditions of the fleet read. */
const CENSUS_TRACES: readonly Partial<ExecuteEvaluationCommandData>[] = [
  {},
  { origin: "application", customMetadata: { environment: "production" } },
  { origin: "application", customMetadata: { environment: "Production" } },
  { origin: "application", customMetadata: { environment: "staging" } },
  { origin: "coding_agent", customMetadata: { environment: "production" } },
  { customMetadata: { environment: "production" } },
  {
    origin: "application",
    customMetadata: { tools: '["lookup_order","refund"]', task_type: "deal_screen" },
  },
  { origin: "application", customMetadata: { tools: "none", task_type: "conflict_check_x" } },
  { computedInput: "Please RESET my password", computedOutput: "Sorry, I cannot do that" },
  { computedInput: "Hook input: run", computedOutput: "done", spanTypes: ["llm"] },
  { computedInput: "what is in my policy?", spanTypes: ["rag", "llm"] },
  { computedOutput: "Here you go" },
];

type CensusPrecondition = Readonly<{ field: string; rule: string; key?: string; value: string }>;

/** The preconditions the fleet stores, metadata keys in their four spellings. */
const CENSUS_PRECONDITIONS: readonly (readonly CensusPrecondition[])[] = [
  ...[
    "environment",
    "metadata.environment",
    "langwatch.metadata.environment",
    "metadata·environment",
  ].map((key) => [
    { field: "traces.origin", rule: "is", value: "application" },
    { field: "metadata.value", rule: "is", key, value: "production" },
  ]),
  [{ field: "traces.origin", rule: "is", value: "coding_agent" }],
  [{ field: "metadata.value", rule: "contains", key: "tools", value: "lookup_order" }],
  [
    {
      field: "metadata.value",
      rule: "matches_regex",
      key: "task_type",
      value: "^(conflict_check|deal_screen)$",
    },
  ],
  [{ field: "input", rule: "matches_regex", value: "password|reset|unlock" }],
  [{ field: "output", rule: "matches_regex", value: "can.?t|cannot|sorry" }],
  [{ field: "input", rule: "not_contains", value: "Hook input:" }],
  [{ field: "spans.type", rule: "is", value: "rag" }],
];

/** Every census trace under a few ids, so a sample of one half keeps some and drops some. */
const CENSUS_RUNS = CENSUS_TRACES.flatMap((fields, index) =>
  [0, 1, 2].map((copy) => ({
    traceId: `trace-census-${index}-${copy}`,
    threadId: `conversation-census-${index}-${copy}`,
    fields,
  })),
);

const ownMappings = {
  mapping: { question: { source: "input" }, answer: { source: "output" } },
  expansions: [],
};

/** One command prepared for a monitor; the run it hands the judge and its events, ids dropped. */
async function prepareCommand(input: {
  monitor: ReturnType<typeof buildMonitor>;
  editorFlag: boolean;
  data: Partial<ExecuteEvaluationCommandData>;
}) {
  const harness = matchHarness({ flag: input.editorFlag, withMicrobatch: true });
  const { deps, events } = await prepare({
    monitor: input.monitor,
    harness,
    attempt: 1,
    overrides: input.data,
  });
  const [run] = deps.evaluations.executeForTrace.mock.calls.map(([call]) => call);
  return {
    run: run ?? null,
    events: events.map(({ id: _id, createdAt: _createdAt, ...event }) => event),
    queued: await harness.queue.takeDue({
      projectId: "project-evaluation-test",
      monitorId: "monitor-test",
      now: Number.MAX_SAFE_INTEGER,
      limit: 10,
    }),
  };
}

/** The move's decision for a monitor row, as the upgrade step reads it. */
function movedColumnsOf(row: Parameters<typeof classifyMonitorMove>[0]) {
  const decision = classifyMonitorMove(row);
  if (decision.outcome !== "mapped") throw new Error(`expected a move, got ${decision.reason}`);
  const level = decision.endRule ? "conversation" : "trace";
  const matchPlan = deriveMonitorMatchPlan({
    level,
    conditions: [],
    selections: [],
    endRule: decision.endRule,
    endConditions: [],
  });
  return { query: decision.statement, endRule: decision.endRule, matchPlan, notes: decision.notes };
}

describe("a trace-level monitor the move gives the every-trace query, its preconditions kept", () => {
  const traceMonitor = (input: { preconditions: unknown; sample: number; moved: boolean }) => {
    const row = {
      level: "trace",
      executionMode: "ON_MESSAGE",
      preconditions: input.preconditions,
      checkType: "custom/test",
      sample: input.sample,
    };
    const moved = input.moved ? movedColumnsOf(row) : null;
    return buildMonitor({
      executionMode: "ON_MESSAGE",
      preconditions: input.preconditions,
      sample: input.sample,
      mappings: ownMappings,
      ...(moved ? { query: moved.query, matchPlan: moved.matchPlan } : {}),
    });
  };

  describe.each([true, false])("given release_online_evaluations_editor is %s", (editorFlag) => {
    describe.each([1, 0.5])("given a sample of %s", (sample) => {
      /** @scenario "A trace-level monitor moved with its preconditions decides as before" */
      it.each(CENSUS_PRECONDITIONS.map((rules, index) => ({ index, rules })))(
        "decides every census trace as the preconditions did (set $index)",
        async ({ rules }) => {
          let ready = 0;
          for (const { traceId, fields } of CENSUS_RUNS) {
            const data = { traceId, ...fields };
            const before = await prepareCommand({
              monitor: traceMonitor({ preconditions: rules, sample, moved: false }),
              editorFlag,
              data,
            });
            const after = await prepareCommand({
              monitor: traceMonitor({ preconditions: rules, sample, moved: true }),
              editorFlag,
              data,
            });
            expect({ traceId, run: after.run, events: after.events }).toEqual({
              traceId,
              run: before.run,
              events: before.events,
            });
            if (after.run) ready += 1;
          }
          expect(ready).toBeLessThan(CENSUS_RUNS.length);
          expect(ready).toBeGreaterThanOrEqual(sample === 1 ? 1 : 0);
        },
      );
    });
  });

  /** @scenario "A trace-level monitor moved with its preconditions decides as before" */
  it("lets the census preconditions both judge and refuse traces", () => {
    const outcomes = CENSUS_PRECONDITIONS.map((rules) =>
      CENSUS_TRACES.map((fields) =>
        preconditions.areMet({
          data: buildExecuteCommand(fields).data,
          preconditions: rules,
          spans: [],
          events: null,
        }),
      ),
    );
    for (const decided of outcomes) {
      expect(decided).toContain(true);
      expect(decided).toContain(false);
    }
  });
});

describe("a conversation-level monitor the move gives the conversation statement", () => {
  const IDLE_SECONDS = 300;
  const conversationMonitor = (input: {
    preconditions: unknown;
    sample: number;
    moved: boolean;
  }) => {
    const row = {
      level: "thread",
      executionMode: "ON_MESSAGE",
      preconditions: input.preconditions,
      checkType: "custom/test",
      threadIdleTimeout: IDLE_SECONDS,
      sample: input.sample,
    };
    const moved = input.moved ? movedColumnsOf(row) : null;
    return buildMonitor({
      executionMode: "ON_MESSAGE",
      level: "thread",
      threadIdleTimeout: IDLE_SECONDS,
      preconditions: input.preconditions,
      sample: input.sample,
      mappings: ownMappings,
      ...(moved ? { query: moved.query, endRule: moved.endRule, matchPlan: moved.matchPlan } : {}),
    });
  };
  /** The thread path's delayed command: the conversation's last trace, after the idle timeout. */
  const threadCommand = (run: (typeof CENSUS_RUNS)[number]) => ({
    traceId: run.traceId,
    threadId: run.threadId,
    threadIdleTimeout: IDLE_SECONDS,
    ...run.fields,
  });
  /** The same end trace, as the micro-batch sends it once the end check returned its row. */
  const matchedEnd = (run: (typeof CENSUS_RUNS)[number]) => ({
    ...threadCommand(run),
    conversation: { stage: "ended" as const },
    microbatch: { variables: null },
  });

  /** @scenario "A conversation-level monitor moved with its preconditions decides each end as the thread path did" */
  it("maps to the conversation statement and a quiet end of the idle timeout", () => {
    const moved = movedColumnsOf({
      level: "thread",
      executionMode: "ON_MESSAGE",
      preconditions: CENSUS_PRECONDITIONS[0],
      checkType: "custom/test",
      threadIdleTimeout: IDLE_SECONDS,
      sample: 1,
    });

    expect(moved.query).toBe(MONITOR_MOVED_CONVERSATION_QUERY);
    expect(moved.endRule).toEqual({ onEndedAttribute: false, alsoEndsWhen: null, quietMinutes: 5 });
    expect(moved.matchPlan).toMatchObject({
      mode: "conversation_end",
      conditions: [],
      variables: [],
      end: { onEndedAttribute: false, quietMinutes: 5, conditions: [] },
    });
    expect(moved.notes).toEqual(["conversation_late_end", "conversation_end_by_time"]);
    expect(
      queryRunsAsPreconditions(
        conversationMonitor({ preconditions: CENSUS_PRECONDITIONS[0], sample: 1, moved: true }),
      ),
    ).toBe(true);
  });

  /** @scenario "A conversation-level monitor moved with its preconditions decides each end as the thread path did" */
  it.each(CENSUS_PRECONDITIONS.map((rules, index) => ({ index, rules })))(
    "judges each matched end as the thread path judged its command (set $index)",
    async ({ rules }) => {
      let ready = 0;
      for (const run of CENSUS_RUNS) {
        const before = await prepareCommand({
          monitor: conversationMonitor({ preconditions: rules, sample: 1, moved: false }),
          editorFlag: true,
          data: threadCommand(run),
        });
        const after = await prepareCommand({
          monitor: conversationMonitor({ preconditions: rules, sample: 1, moved: true }),
          editorFlag: true,
          data: matchedEnd(run),
        });
        expect({ traceId: run.traceId, ready: after.run !== null, events: after.events }).toEqual({
          traceId: run.traceId,
          ready: before.run !== null,
          events: before.events,
        });
        expect(after.run?.mappings ?? null).toEqual(before.run?.mappings ?? null);
        if (after.run) ready += 1;
      }
      expect(ready).toBeGreaterThan(0);
      expect(ready).toBeLessThan(CENSUS_RUNS.length);
    },
  );

  /** @scenario "A conversation-level monitor moved with its preconditions decides each end as the thread path did" */
  it("queues the thread command of a moved monitor as an end instead of judging it", async () => {
    const [run] = CENSUS_RUNS;
    const after = await prepareCommand({
      monitor: conversationMonitor({ preconditions: [], sample: 1, moved: true }),
      editorFlag: true,
      data: threadCommand(run!),
    });

    expect(after.run).toBeNull();
    expect(after.queued).toHaveLength(1);
  });

  describe.each([1, 0.5])("given the editor flag is off and a sample of %s", (sample) => {
    /** @scenario "A conversation-level monitor moved with its preconditions decides each end as the thread path did" */
    it.each(CENSUS_PRECONDITIONS.map((rules, index) => ({ index, rules })))(
      "takes the thread path, sampled by trace id (set $index)",
      async ({ rules }) => {
        for (const run of CENSUS_RUNS) {
          const data = threadCommand(run);
          const before = await prepareCommand({
            monitor: conversationMonitor({ preconditions: rules, sample, moved: false }),
            editorFlag: false,
            data,
          });
          const after = await prepareCommand({
            monitor: conversationMonitor({ preconditions: rules, sample, moved: true }),
            editorFlag: false,
            data,
          });
          expect({ run: after.run, events: after.events, queued: after.queued }).toEqual({
            run: before.run,
            events: before.events,
            queued: [],
          });
        }
      },
    );
  });

  /** @scenario "A conversation-level monitor moved with its preconditions decides each end as the thread path did" */
  it("samples by conversation below a sample of 1, so it keeps other conversations", () => {
    const sample = 0.5;
    const byTrace = CENSUS_RUNS.map((run) =>
      isEvaluationSampled({ traceId: run.traceId, monitorId: "monitor-test", sample }),
    );
    const byConversation = CENSUS_RUNS.map((run) =>
      isEvaluationSampled({
        traceId: `conversation:${run.threadId}`,
        monitorId: "monitor-test",
        sample,
      }),
    );
    const moved = movedColumnsOf({
      level: "thread",
      executionMode: "ON_MESSAGE",
      preconditions: [],
      checkType: "custom/test",
      threadIdleTimeout: IDLE_SECONDS,
      sample,
    });

    expect(byConversation).not.toEqual(byTrace);
    expect(moved.notes).toContain("conversation_sample_subset");
  });
});
