import type { TriggerSummary } from "@langwatch/automation-contract";
import {
  EVALUATION_COMPLETED_EVENT_TYPE,
  EVALUATION_REPORTED_EVENT_TYPE,
  type EvaluationApi,
  type EvaluationRunData,
} from "@langwatch/evaluation-contract";
import { createTenantId, type Event } from "@langwatch/eventing";
import type { Monitor } from "@langwatch/monitor-contract";
/**
 * @vitest-environment node
 * Automation reacts to trace's and evaluation's existing events from its own side (§9).
 * Spec: modules/automation/specs/automation-peer-subscribers.feature
 * Spec: specs/trace-processing/blank-trace-id-consumers.feature
 */
import type * as Observability from "@langwatch/observability";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import {
  BLANK_TRACE_ID_SKIPPED,
  ORIGIN_RESOLVED_EVENT_TYPE,
  SPAN_RECEIVED_EVENT_TYPE,
  traceSummaryLookupInputSchema,
  type TraceSummaryData,
} from "@langwatch/trace-contract";
import { IMPORTED_SPAN_ATTRIBUTE } from "@langwatch/trace-contract/trace-import";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  automationPeerSubscribers,
  inertPeerReactions,
} from "../../__tests__/fixtures/pipeline-test-harness.ts";
import { settlementTrigger } from "../../__tests__/fixtures/settlement.fixtures.ts";
import {
  failingResultsPlan,
  fixedQueryFlag,
  followUpMonitor,
  microbatchPlan,
  labelRemovalOver,
  monitorGateOver,
  recordingMicrobatchQueue,
} from "../../__tests__/testing.ts";
import type { AutomationGraphActivity } from "../../features/graph-alert/services/automation-graph-activity.service.ts";
import type { AutomationMatchRecordMetricsSink } from "../../features/runaway/services/automation-match-record-metrics.service.ts";
import type { AutomationTriggerMatchRecorder } from "../../features/settlement/services/automation-trigger-match-dispatcher.service.ts";
import type { AutomationTraceTriggerCatalogueRepository } from "../../repositories/automation-trace-trigger-catalogue.repository.ts";
import type { AutomationEvaluationTraceSummary } from "../../services/automation-evaluation-subscriber.service.ts";
import { AutomationEvaluationSubscriberService } from "../../services/automation-evaluation-subscriber.service.ts";
import type { AutomationEvaluationTriggerFilter } from "../../services/automation-evaluation-trigger-filter.service.ts";
import { recordTriggerMatchDedupeId } from "../automation.pipeline.ts";
import { handleGraphTriggerActivity } from "../graph-trigger-activity.subscriber.ts";

const logged = await vi.hoisted(async () => {
  const { createTestLogger } = await import("@langwatch/test-harness");
  return createTestLogger();
});

vi.mock("@langwatch/observability", async (importActual) => {
  const actual = await importActual<typeof Observability>();
  return { ...actual, createLogger: () => logged.logger };
});

const NOW = 1_800_000_000_000;

type Call = { reaction: string; input: unknown };

function routed() {
  const calls: Call[] = [];
  const subscribers = automationPeerSubscribers({
    handleTraceActivity: async (input) => void calls.push({ reaction: "trace", input }),
    handleEvaluationSettled: async (input) => void calls.push({ reaction: "evaluation", input }),
    handleEvaluationGraphTriggerActivity: async (event, context) =>
      void calls.push({ reaction: "graph", input: { event, context } }),
  });
  return { calls, subscribers };
}

function event(input: { type: string; aggregateId: string; data: Record<string, unknown> }): Event {
  return {
    id: `event-${input.type}`,
    aggregateId: input.aggregateId,
    aggregateType: "owner",
    tenantId: createTenantId("project-1"),
    createdAt: NOW,
    occurredAt: NOW,
    type: input.type,
    version: "2026-01-01",
    data: input.data,
  };
}

/** Delivers one event twice, as an at-least-once redelivery would. */
async function deliverTwice(input: { lane: string; event: Event }) {
  const { calls, subscribers } = routed();
  const subscriber = subscribers.get(`automations.${input.lane}`);
  expect(subscriber, `no peer subscriber named ${input.lane}`).toBeDefined();
  const context = { tenantId: "project-1", aggregateId: input.event.aggregateId };
  await subscriber?.handle(input.event, context);
  await subscriber?.handle(input.event, context);
  return calls;
}

describe("automation's peer subscribers", () => {
  describe("when they register", () => {
    /** @scenario "Automation carries main's settle windows on its own peer lanes" */
    it("debounces trigger matching per aggregate and graph sweeps per tenant, as main did", () => {
      const { subscribers } = routed();
      const lane = (name: string) => subscribers.get(`automations.${name}`);
      const spanMatch = lane("traceSpanTriggerMatch");
      const evaluationMatch = lane("evaluationCompletedTriggerMatch");
      const graph = lane("traceSpanGraphActivity");
      const spanEvent = event({ type: SPAN_RECEIVED_EVENT_TYPE, aggregateId: "trace-1", data: {} });

      expect(spanMatch?.eventTypes).toEqual([SPAN_RECEIVED_EVENT_TYPE]);
      expect(spanMatch?.options?.delay).toBe(30_000);
      expect(evaluationMatch?.options?.delay).toBe(10_000);
      expect(graph?.options?.delay).toBe(5_000);
      expect(graph?.options?.groupKeyFn?.(spanEvent)).toBe("graph-trigger-activity:project-1");
      expect([...subscribers.keys()].toSorted()).toEqual(
        [
          "traceSpanTriggerMatch",
          "traceOriginTriggerMatch",
          "evaluationCompletedTriggerMatch",
          "evaluationReportedTriggerMatch",
          "traceSpanGraphActivity",
          "traceOriginGraphActivity",
          "evaluationCompletedGraphActivity",
          "evaluationReportedGraphActivity",
          "monitorDeletedFollowUps",
          "monitorReplicatedFollowUps",
          "evaluationBatchWindowSettledAlerts",
        ]
          .map((name) => `automations.${name}`)
          .toSorted(),
      );
    });
  });

  describe("when a span of the import door arrives", () => {
    /**
     * @see modules/trace/specs/trace-import.feature
     * @scenario "Nothing reacts to an imported trace as news"
     */
    it("queues neither trigger matching nor a graph sweep, where a normal span queues both", () => {
      const { subscribers } = routed();
      const span = (attributes: { key: string }[]) =>
        event({
          type: SPAN_RECEIVED_EVENT_TYPE,
          aggregateId: "trace-1",
          data: { span: { attributes } },
        });

      for (const lane of ["traceSpanTriggerMatch", "traceSpanGraphActivity"]) {
        const filter = subscribers.get(`automations.${lane}`)?.options?.enqueue?.filter;
        expect(filter?.(span([{ key: IMPORTED_SPAN_ATTRIBUTE }])), lane).toBe(false);
        expect(filter?.(span([{ key: "customer" }])), lane).toBe(true);
      }
    });
  });

  describe("when the queue asks which lanes are limited", () => {
    /** @scenario "The jobs an evaluation's result starts in another pipeline are limited" */
    it("limits its lanes for an evaluation's result, going first, and no other lane", () => {
      const limited = [...routed().subscribers]
        .filter(([, subscriber]) => subscriber.options?.limitedSlots)
        .map(([name, subscriber]) => [name, subscriber.options?.limitedSlots]);

      expect(Object.fromEntries(limited)).toEqual({
        "automations.evaluationCompletedTriggerMatch": "first",
        "automations.evaluationReportedTriggerMatch": "first",
        "automations.evaluationCompletedGraphActivity": "first",
        "automations.evaluationReportedGraphActivity": "first",
      });
    });
  });

  describe("when trace's span event is delivered twice", () => {
    /** @scenario "A trace's span event wakes trace trigger matching, the same on redelivery" */
    it("hands trace matching the same trace, type and instant both times", async () => {
      const calls = await deliverTwice({
        lane: "traceSpanTriggerMatch",
        event: event({ type: SPAN_RECEIVED_EVENT_TYPE, aggregateId: "trace-1", data: {} }),
      });

      const expected = {
        reaction: "trace",
        input: {
          projectId: "project-1",
          traceId: "trace-1",
          eventType: SPAN_RECEIVED_EVENT_TYPE,
          occurredAt: NOW,
          createdAt: NOW,
        },
      };
      expect(calls).toEqual([expected, expected]);
    });
  });

  describe("when evaluation's reported event is delivered twice", () => {
    /** @scenario "An evaluation's settling event wakes evaluation trigger matching, the same on redelivery" */
    it("hands evaluation matching the same status and trace both times", async () => {
      const calls = await deliverTwice({
        lane: "evaluationReportedTriggerMatch",
        event: event({
          type: EVALUATION_REPORTED_EVENT_TYPE,
          aggregateId: "eval-1",
          data: { status: "processed", traceId: "trace-1", evaluatorId: "e", evaluatorType: "t" },
        }),
      });

      const expected = {
        reaction: "evaluation",
        input: {
          projectId: "project-1",
          evaluationId: "eval-1",
          status: "processed",
          traceId: "trace-1",
          result: {
            status: "processed",
            traceId: "trace-1",
            evaluatorId: "e",
            evaluatorType: "t",
          },
          occurredAt: NOW,
          createdAt: NOW,
        },
      };
      expect(calls).toEqual([expected, expected]);
    });
  });

  describe.each([
    { lane: "traceSpanGraphActivity", type: SPAN_RECEIVED_EVENT_TYPE, data: {}, input: {} },
    {
      lane: "traceOriginGraphActivity",
      type: ORIGIN_RESOLVED_EVENT_TYPE,
      data: { origin: "application", reason: "root" },
      input: {},
    },
    {
      lane: "evaluationCompletedGraphActivity",
      type: EVALUATION_COMPLETED_EVENT_TYPE,
      data: { evaluationId: "eval-1", status: "processed" },
      input: { createdAt: NOW },
    },
  ])("when $type reaches $lane twice", ({ lane, type, data, input }) => {
    /** @scenario "Project activity wakes the graph-alert sweep, the same on redelivery" */
    it("sweeps the project's graph triggers with the same inputs both times", async () => {
      const calls = await deliverTwice({
        lane,
        event: event({ type, aggregateId: "agg-1", data }),
      });

      const expected = {
        reaction: "graph",
        input: { event: { occurredAt: NOW, ...input }, context: { tenantId: "project-1" } },
      };
      expect(calls).toEqual([expected, expected]);
    });
  });

  describe.each([
    { lane: "evaluationReportedGraphActivity", type: EVALUATION_REPORTED_EVENT_TYPE },
    { lane: "evaluationCompletedGraphActivity", type: EVALUATION_COMPLETED_EVENT_TYPE },
  ])("when a batch result dated sixteen hours ago reaches $lane", ({ lane, type }) => {
    /** @scenario "A batch result checks graph alerts at once, whatever period it is dated in" */
    it("checks the project's graph alerts", async () => {
      const checked: string[] = [];
      const activity = createApiFixture<AutomationGraphActivity>({
        getActiveGraphTriggersForProject: async () => [settlementTrigger("SEND_EMAIL")],
        evaluateGraphTrigger: async (input) => {
          checked.push(input.triggerId);
          return { ...input, status: "not_breached", value: 0 };
        },
      });
      const subscribers = automationPeerSubscribers({
        ...inertPeerReactions,
        handleEvaluationGraphTriggerActivity: (activityEvent, context) =>
          handleGraphTriggerActivity(activity, activityEvent, context),
      });
      const writtenAt = Date.now();
      const data = { evaluationId: "eval-1", evaluatorId: "e", evaluatorType: "t" };
      const dated = {
        ...event({ type, aggregateId: "eval-1", data: { ...data, status: "processed" } }),
        occurredAt: writtenAt - 16 * 60 * 60 * 1000,
        createdAt: writtenAt,
      };

      await subscribers
        .get(`automations.${lane}`)
        ?.handle(dated, { tenantId: "project-1", aggregateId: "eval-1" });

      expect(checked).toHaveLength(1);
    });
  });

  describe("when a backfill or audit result is reported", () => {
    const reported = (aggregateId: string, origin?: string) =>
      event({
        type: EVALUATION_REPORTED_EVENT_TYPE,
        aggregateId,
        data: {
          status: "processed",
          traceId: "trace-1",
          evaluatorId: "e",
          evaluatorType: "t",
          ...(origin ? { origin } : {}),
        },
      });

    /** @scenario "Backfill results start no automation" */
    it("sweeps no graph trigger", async () => {
      const calls = await deliverTwice({
        lane: "evaluationReportedGraphActivity",
        event: reported("eval-history", "backfill"),
      });

      expect(calls).toEqual([]);
    });

    /** @scenario "An audit result checks no graph alert" */
    it("sweeps no graph trigger for an audit either", async () => {
      const calls = await deliverTwice({
        lane: "evaluationReportedGraphActivity",
        event: reported("eval-audit", "audit"),
      });

      expect(calls).toEqual([]);
    });

    const makeId = (name: string, input: Event) => {
      const deduplication = routed().subscribers.get(`automations.${name}`)?.options?.deduplication;
      return typeof deduplication === "object" ? deduplication.makeId(input) : undefined;
    };

    /** @scenario "An audit result does not replace the pending match of an ordinary result" */
    it("keeps an audit out of the pending jobs of an ordinary result on the same trace", () => {
      const ordinary = reported("eval-live");
      const audit = reported("eval-audit", "audit");

      for (const lane of ["evaluationReportedTriggerMatch", "evaluationReportedGraphActivity"]) {
        expect(makeId(lane, audit)).toBeDefined();
        expect(makeId(lane, audit)).not.toBe(makeId(lane, ordinary));
      }
    });

    /** @scenario "Backfill results start no automation" */
    it("never takes the pending job of an ordinary result on the same trace", () => {
      const ordinary = reported("eval-live");
      const history = reported("eval-history", "backfill");

      expect(makeId("evaluationReportedTriggerMatch", history)).not.toBe(
        makeId("evaluationReportedTriggerMatch", ordinary),
      );
      expect(makeId("evaluationReportedGraphActivity", history)).not.toBe(
        makeId("evaluationReportedGraphActivity", ordinary),
      );
      expect(makeId("evaluationReportedGraphActivity", ordinary)).toBe(
        "graph-trigger-activity:project-1",
      );
    });
  });
});

function trigger(filters: Record<string, unknown>): TriggerSummary {
  return {
    id: "trigger-1",
    projectId: "project-1",
    name: "Automation",
    action: "SEND_EMAIL",
    triggerKind: "AUTOMATION",
    actionParams: {},
    filters,
    filterQuery: null,
    alertType: "WARNING",
    message: "",
    customGraphId: null,
    notificationCadence: "immediate",
    traceDebounceMs: 30_000,
    templates: {
      slackTemplateType: null,
      slackTemplate: null,
      emailSubjectTemplate: null,
      emailBodyTemplate: null,
    },
  };
}

function summary(overrides: Partial<TraceSummaryData> = {}): TraceSummaryData {
  return {
    traceId: "trace-1",
    spanCount: 1,
    totalDurationMs: 10,
    computedIOSchemaVersion: "1",
    computedInput: "in",
    computedOutput: "out",
    timeToFirstTokenMs: null,
    timeToLastTokenMs: null,
    tokensPerSecond: null,
    containsErrorStatus: false,
    containsOKStatus: true,
    errorMessage: null,
    models: [],
    totalCost: null,
    nonBilledCost: null,
    tokensEstimated: false,
    totalPromptTokenCount: null,
    totalCompletionTokenCount: null,
    outputFromRootSpan: true,
    outputSpanEndTimeMs: NOW,
    blockedByGuardrail: false,
    rootSpanType: null,
    containsAi: true,
    containsPrompt: false,
    selectedPromptId: null,
    selectedPromptSpanId: null,
    selectedPromptStartTimeMs: null,
    lastUsedPromptId: null,
    lastUsedPromptVersionNumber: null,
    lastUsedPromptVersionId: null,
    lastUsedPromptSpanId: null,
    lastUsedPromptStartTimeMs: null,
    topicId: null,
    subTopicId: null,
    annotationIds: [],
    attributes: { "langwatch.origin": "application" },
    traceName: "trace",
    occurredAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
    LastEventOccurredAt: NOW,
    ...overrides,
  };
}

function run(
  traceId: string | null,
  overrides: Partial<EvaluationRunData> = {},
): EvaluationRunData {
  return {
    evaluationId: "eval-1",
    evaluatorId: "evaluator-1",
    evaluatorType: "custom/test",
    evaluatorName: null,
    traceId,
    isGuardrail: false,
    status: "processed",
    score: null,
    passed: null,
    label: null,
    details: null,
    inputs: null,
    error: null,
    errorDetails: null,
    createdAt: NOW,
    updatedAt: NOW,
    LastEventOccurredAt: NOW,
    archivedAt: null,
    scheduledAt: NOW,
    startedAt: NOW,
    completedAt: NOW,
    costId: null,
    ...overrides,
  };
}

function service(
  input: {
    found?: TraceSummaryData | null;
    runTraceId?: string | null;
    run?: Partial<EvaluationRunData>;
    triggers?: TriggerSummary[];
    queryFlagOn?: boolean;
    monitors?: Monitor[];
  } = {},
) {
  const sent: Parameters<AutomationTriggerMatchRecorder["send"]>[0][] = [];
  const findRunByEvaluationId = vi.fn<EvaluationApi["findRunByEvaluationId"]>(async () =>
    input.runTraceId === undefined ? null : run(input.runTraceId, input.run),
  );
  // Parses its input as TraceService.findSummary does, so a refused id throws here too.
  const findSummary = vi.fn<AutomationEvaluationTraceSummary["findSummary"]>(async (lookup) => {
    traceSummaryLookupInputSchema.parse(lookup);
    return input.found === undefined ? summary() : input.found;
  });
  const microbatchQueue = recordingMicrobatchQueue();
  const reactions = AutomationEvaluationSubscriberService.create({
    monitorGate: monitorGateOver(input.monitors ?? []),
    labels: labelRemovalOver(),
    triggers: createApiFixture<AutomationTraceTriggerCatalogueRepository>({
      findActiveTraceTriggersForProject: async () =>
        input.triggers ?? [
          trigger({}),
          { ...trigger({ "evaluations.passed": { "evaluator-1": ["true"] } }), id: "trigger-2" },
        ],
    }),
    graphActivity: createApiFixture<AutomationGraphActivity>(),
    traces: createApiFixture<AutomationEvaluationTraceSummary>({
      findSummary,
    }),
    evaluationFilters: createApiFixture<AutomationEvaluationTriggerFilter>({
      readsEvaluations: ({ filters }) => Object.keys(filters).length > 0,
    }),
    triggerMatches: createApiFixture<AutomationTriggerMatchRecorder>({
      send: async (match) => void sent.push(match),
    }),
    matchRecordMetrics: createApiFixture<AutomationMatchRecordMetricsSink>({
      countRecorded: () => undefined,
    }),
    queryFlag: fixedQueryFlag(input.queryFlagOn ?? false),
    microbatchQueue,
    runs: createApiFixture<EvaluationApi>({
      findRunByEvaluationId,
    }),
  });
  return { reactions, sent, findRunByEvaluationId, findSummary, microbatchQueue };
}

describe("AutomationEvaluationSubscriberService", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  const traceActivity = {
    projectId: "project-1",
    traceId: "trace-1",
    eventType: SPAN_RECEIVED_EVENT_TYPE,
    occurredAt: NOW,
  };

  describe("given a settled trace that passes the origin guard", () => {
    /** @scenario "A trace's span event wakes trace trigger matching, the same on redelivery" */
    it("records one match identity per trace trigger, the same on redelivery", async () => {
      const { reactions, sent } = service();

      await reactions.handleTraceActivity(traceActivity);
      await reactions.handleTraceActivity(traceActivity);

      expect(
        sent.map(({ triggerId, traceId, occurredAt }) => [triggerId, traceId, occurredAt]),
      ).toEqual([
        ["trigger-1", "trace-1", NOW],
        ["trigger-1", "trace-1", NOW],
      ]);
    });
  });

  describe("given a late origin resolution dated at its trace's start", () => {
    const HOUR = 60 * 60 * 1000;
    const lateResolution = {
      projectId: "project-1",
      traceId: "trace-1",
      eventType: ORIGIN_RESOLVED_EVENT_TYPE,
      occurredAt: NOW - 2 * HOUR,
      createdAt: NOW,
      origin: "application",
    };

    /** @scenario "A late application mark wakes trace trigger matching before the summary folds it" */
    it("matches on the event's own origin, judged stale by its processing time", async () => {
      const { reactions, sent } = service({
        found: summary({ attributes: {}, occurredAt: NOW - 2 * HOUR }),
        triggers: [trigger({})],
      });

      await reactions.handleTraceActivity(lateResolution);

      expect(sent.map(({ triggerId }) => triggerId)).toEqual(["trigger-1"]);
    });

    /** @scenario "A late application mark wakes trace trigger matching before the summary folds it" */
    it("records nothing when the event itself was created over an hour ago", async () => {
      const { reactions, sent } = service({
        found: summary({ attributes: {}, occurredAt: NOW - 2 * HOUR }),
        triggers: [trigger({})],
      });

      await reactions.handleTraceActivity({ ...lateResolution, createdAt: NOW - 2 * HOUR });

      expect(sent).toEqual([]);
    });
  });

  describe("given a trace the origin guard refuses", () => {
    /**
     * @scenario "Automation applies trace's origin guard to the folded summary"
     * @scenario "A replayed trace does not re-fire an alert"
     */
    it("records nothing for a trace with no resolved origin", async () => {
      const { reactions, sent } = service({ found: summary({ attributes: {} }) });

      await reactions.handleTraceActivity(traceActivity);

      expect(sent).toEqual([]);
    });

    it("records nothing for a stale event", async () => {
      const { reactions, sent } = service();

      await reactions.handleTraceActivity({
        ...traceActivity,
        occurredAt: NOW - 60 * 60 * 1000 - 1,
      });

      expect(sent).toEqual([]);
    });

    it("records nothing while the trace has no summary", async () => {
      const { reactions, sent } = service({ found: null });

      await reactions.handleTraceActivity(traceActivity);

      expect(sent).toEqual([]);
    });
  });

  describe("given a trace event whose trace id addresses no trace", () => {
    beforeEach(() => {
      logged.lines.length = 0;
    });

    /** @scenario "Automation's trace trigger matching skips a trace whose id addresses no trace" */
    it.each([
      ["an empty id", "", SPAN_RECEIVED_EVENT_TYPE, "automations.traceSpanTriggerMatch"],
      [
        "an id of NUL bytes",
        "\u0000\u0000",
        SPAN_RECEIVED_EVENT_TYPE,
        "automations.traceSpanTriggerMatch",
      ],
      [
        "an empty id on an origin resolution",
        "",
        ORIGIN_RESOLVED_EVENT_TYPE,
        "automations.traceOriginTriggerMatch",
      ],
    ])(
      "reads no summary, records nothing and completes for %s",
      async (_, traceId, eventType, consumer) => {
        const { reactions, sent, findSummary } = service();

        await reactions.handleTraceActivity({ ...traceActivity, traceId, eventType });

        expect(findSummary).not.toHaveBeenCalled();
        expect(sent).toEqual([]);
        expect(logged.lines.filter((line) => line.msg === BLANK_TRACE_ID_SKIPPED)).toEqual([
          expect.objectContaining({ level: 40, consumer, traceIdLength: traceId.length }),
        ]);
      },
    );
  });

  describe("given a completed evaluation whose event carries no trace", () => {
    /** @scenario "A completed evaluation's trace is read through EvaluationApi" */
    it("reads the run's trace and matches the triggers that read evaluations", async () => {
      const { reactions, sent, findRunByEvaluationId } = service({ runTraceId: "trace-1" });

      await reactions.handleEvaluationSettled({
        projectId: "project-1",
        result: {},
        evaluationId: "eval-1",
        status: "processed",
        occurredAt: NOW,
        createdAt: NOW,
      });

      expect(findRunByEvaluationId).toHaveBeenCalledWith({
        tenantId: "project-1",
        evaluationId: "eval-1",
      });
      expect(sent.map(({ triggerId, traceId }) => [triggerId, traceId])).toEqual([
        ["trigger-2", "trace-1"],
      ]);
    });
  });

  describe("given evaluation triggers that follow up on online evaluations", () => {
    /** @scenario "An evaluation result does not wake a trigger whose evaluation is gone" */
    it("matches only the trigger whose evaluation still exists", async () => {
      const reads = { "evaluations.passed": { "evaluator-1": ["true"] } };
      const { reactions, sent } = service({
        runTraceId: "trace-1",
        triggers: [
          { ...trigger(reads), id: "trigger-gone", monitorId: "monitor-gone" },
          { ...trigger(reads), id: "trigger-live", monitorId: "monitor-live" },
        ],
        monitors: [followUpMonitor({ id: "monitor-live" })],
      });

      await reactions.handleEvaluationSettled({
        projectId: "project-1",
        result: {},
        evaluationId: "eval-1",
        status: "processed",
        occurredAt: NOW,
        createdAt: NOW,
      });

      expect(sent.map(({ triggerId }) => triggerId)).toEqual(["trigger-live"]);
    });
  });

  describe("given a project whose automations read no evaluation", () => {
    /** @scenario "An evaluation in a project with no evaluation trigger reads no trace" */
    it("returns before reading the trace summary", async () => {
      const { reactions, sent, findSummary } = service({
        runTraceId: "trace-1",
        triggers: [trigger({})],
      });

      await reactions.handleEvaluationSettled({
        projectId: "project-1",
        result: {},
        evaluationId: "eval-1",
        status: "processed",
        occurredAt: NOW,
        createdAt: NOW,
      });

      expect(findSummary).not.toHaveBeenCalled();
      expect(sent).toEqual([]);
    });
  });

  describe("given an evaluation settled now on an old trace", () => {
    const DAY = 24 * 60 * 60 * 1000;
    const settledNow = {
      projectId: "project-1",
      evaluationId: "eval-1",
      status: "processed" as const,
      result: {},
      occurredAt: NOW,
      createdAt: NOW,
    };

    /** @scenario "A result on a trace too old for online evaluations fires no alert" */
    it("records nothing when the trace started over four days ago", async () => {
      const { reactions, sent } = service({
        runTraceId: "trace-1",
        found: summary({ occurredAt: NOW - 4 * DAY - 1 }),
      });

      await reactions.handleEvaluationSettled(settledNow);

      expect(sent).toEqual([]);
    });

    /** @scenario "A result on a trace too old for online evaluations fires no alert" */
    it("falls back to the storage anchor when the trace has no start time", async () => {
      const { reactions, sent } = service({
        runTraceId: "trace-1",
        found: summary({ occurredAt: 0, storageAnchorMs: NOW - 4 * DAY - 1 }),
      });

      await reactions.handleEvaluationSettled(settledNow);

      expect(sent).toEqual([]);
    });

    /** @scenario "A result on a trace too old for online evaluations fires no alert" */
    it("matches when the trace started three days ago", async () => {
      const { reactions, sent } = service({
        runTraceId: "trace-1",
        found: summary({ occurredAt: NOW - 3 * DAY - 60_000 }),
      });

      await reactions.handleEvaluationSettled(settledNow);

      expect(sent.map(({ traceId }) => traceId)).toEqual(["trace-1"]);
    });
  });

  describe("given two evaluations of one trace whose results land a minute apart", () => {
    /** @scenario "A later result on the same trace opens a settle window of its own" */
    it("records a match for each, under different match identities", async () => {
      const { reactions, sent } = service({ runTraceId: "trace-1" });
      const traceEndedAt = NOW - 120_000;
      const land = (input: { evaluationId: string; createdAt: number }) =>
        reactions.handleEvaluationSettled({
          projectId: "project-1",
          result: {},
          status: "processed",
          occurredAt: traceEndedAt,
          ...input,
        });

      await land({ evaluationId: "eval-1", createdAt: NOW - 60_000 });
      await land({ evaluationId: "eval-2", createdAt: NOW });
      await land({ evaluationId: "eval-2", createdAt: NOW });

      const identities = sent.map((match) =>
        recordTriggerMatchDedupeId({ ...match, tenantId: String(match.tenantId) }),
      );
      expect(identities).toHaveLength(3);
      expect(identities[1]).not.toBe(identities[0]);
      expect(identities[2]).toBe(identities[1]);
    });
  });

  describe("given an evaluation dated by its span end", () => {
    const HOUR = 60 * 60 * 1000;

    /** @scenario "An evaluation settled late still matches, judged stale by its processing time" */
    it("matches when the span ended over an hour ago but the event was created now", async () => {
      const { reactions, sent } = service({ runTraceId: "trace-1" });

      await reactions.handleEvaluationSettled({
        projectId: "project-1",
        result: {},
        evaluationId: "eval-1",
        status: "processed",
        occurredAt: NOW - 2 * HOUR,
        createdAt: NOW,
      });

      expect(sent.map(({ traceId }) => traceId)).toEqual(["trace-1"]);
    });

    /** @scenario "An evaluation settled late still matches, judged stale by its processing time" */
    it("records nothing when the event itself was created over an hour ago", async () => {
      const { reactions, sent } = service({ runTraceId: "trace-1" });

      await reactions.handleEvaluationSettled({
        projectId: "project-1",
        result: {},
        evaluationId: "eval-1",
        status: "processed",
        occurredAt: NOW,
        createdAt: NOW - 2 * HOUR,
      });

      expect(sent).toEqual([]);
    });
  });

  describe("given a trigger on failing results of monitor_1 written as one statement", () => {
    const onFailures: TriggerSummary = {
      ...trigger({}),
      id: "on-failures",
      query: "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0",
      matchPlan: failingResultsPlan("monitor_1"),
    };

    async function settle(input: {
      result: Parameters<
        ReturnType<typeof service>["reactions"]["handleEvaluationSettled"]
      >[0]["result"];
      run?: Partial<EvaluationRunData>;
      queryFlagOn?: boolean;
      traceStartedAt?: number;
    }) {
      const { reactions, sent } = service({
        triggers: [onFailures],
        ...(input.traceStartedAt === undefined
          ? {}
          : { found: summary({ occurredAt: input.traceStartedAt }) }),
        runTraceId: "trace-1",
        run: input.run,
        queryFlagOn: input.queryFlagOn ?? true,
      });
      await reactions.handleEvaluationSettled({
        projectId: "project-1",
        evaluationId: "eval-1",
        status: "processed",
        result: input.result,
        occurredAt: NOW,
        createdAt: NOW,
      });
      return sent.map((match) => `${match.triggerId}:${match.traceId}`);
    }

    describe("when an online result of monitor_1 fails", () => {
      /** @scenario "An evaluation result that passes the evaluation-event conditions records a match" */
      it("records one match for its trace, reading the evaluator off the run", async () => {
        await expect(
          settle({
            result: { passed: false, origin: "online" },
            run: { evaluatorId: "monitor_1" },
          }),
        ).resolves.toEqual(["on-failures:trace-1"]);
      });
    });

    describe("when an online result fails on a trace that arrived almost three days late", () => {
      /** @scenario "A result on a trace too old for online evaluations fires no alert" */
      it("records one match for its trace", async () => {
        await expect(
          settle({
            result: { passed: false, origin: "online" },
            run: { evaluatorId: "monitor_1" },
            traceStartedAt: NOW - 71 * 60 * 60 * 1000,
          }),
        ).resolves.toEqual(["on-failures:trace-1"]);
      });
    });

    describe("when the result passes, or a result of another evaluation fails", () => {
      /** @scenario "A result that does not pass the evaluation-event conditions records nothing" */
      it("records nothing", async () => {
        await expect(
          settle({ result: { passed: true, origin: "online" }, run: { evaluatorId: "monitor_1" } }),
        ).resolves.toEqual([]);
        await expect(
          settle({
            result: { passed: false, origin: "online" },
            run: { evaluatorId: "monitor_2" },
          }),
        ).resolves.toEqual([]);
      });
    });

    describe("when a failing result arrives from a backfill, an audit or a guardrail", () => {
      /** @scenario "Backfill and audit results never fire and guardrail results do" */
      it("records only the guardrail result", async () => {
        const failing = { evaluatorId: "monitor_1", passed: false } as const;
        await expect(settle({ result: { ...failing, origin: "backfill" } })).resolves.toEqual([]);
        await expect(settle({ result: { ...failing, origin: "audit" } })).resolves.toEqual([]);
        await expect(
          settle({ result: { ...failing, origin: null, isGuardrail: true } }),
        ).resolves.toEqual(["on-failures:trace-1"]);
      });
    });

    describe("when the editor flag is off", () => {
      /** @scenario "With the flag off a trigger that has only a query matches nothing" */
      it("records nothing for the failing online result", async () => {
        await expect(
          settle({
            result: { passed: false, origin: "online" },
            run: { evaluatorId: "monitor_1" },
            queryFlagOn: false,
          }),
        ).resolves.toEqual([]);
      });
    });
  });

  describe("given a micro-batch trigger on evaluations of monitor_1", () => {
    const onRefunds: TriggerSummary = {
      ...trigger({}),
      id: "on-refunds",
      query:
        "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' " +
        "AND positionCaseInsensitive(Details, 'refund') > 0",
      matchPlan: microbatchPlan("evaluations", [
        { column: "EvaluatorId", operator: "equals", value: "monitor_1" },
      ]),
    };

    async function land(evaluatorId: string) {
      const { reactions, sent, microbatchQueue } = service({
        triggers: [onRefunds],
        runTraceId: "trace-1",
        run: { evaluatorId },
        queryFlagOn: true,
      });
      await reactions.handleEvaluationSettled({
        projectId: "project-1",
        evaluationId: "eval-1",
        status: "processed",
        result: { passed: false, origin: "online" },
        occurredAt: NOW,
        createdAt: NOW,
      });
      return { sent, appended: microbatchQueue.appended };
    }

    describe("when a result of monitor_1 lands", () => {
      /** @scenario "A landed result is queued for a micro-batch trigger on evaluations when its row holds" */
      it("queues it by its own id with its trace id, and not a result of another evaluation", async () => {
        const own = await land("monitor_1");
        expect(own.sent).toEqual([]);
        expect(own.appended).toEqual([
          expect.objectContaining({
            projectId: "project-1",
            subject: "evaluations",
            traceId: "trace-1",
            evaluationId: "eval-1",
          }),
        ]);

        const other = await land("monitor_2");
        expect(other.appended).toEqual([]);
      });
    });
  });
});
