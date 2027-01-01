import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import { createTenantId } from "@langwatch/eventing";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { MonitorSummary } from "@langwatch/monitor-contract";
import type * as Observability from "@langwatch/observability";
import { type OtlpKeyValue, type OtlpSpan } from "@langwatch/otlp/trace-request";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import {
  BLANK_TRACE_ID_SKIPPED,
  MAX_PROCESSED_SPANS,
  ORIGIN_RESOLVED_EVENT_TYPE,
  ORIGIN_RESOLVED_EVENT_VERSION_LATEST,
  SPAN_RECEIVED_EVENT_TYPE,
  SPAN_RECEIVED_EVENT_VERSION_LATEST,
  TOPIC_ASSIGNED_EVENT_TYPE,
  TOPIC_ASSIGNED_EVENT_VERSION_LATEST,
  TRACK_EVENT_SPAN_NAME,
  isSpanReceivedEvent,
  traceSummaryLookupInputSchema,
  type TraceProcessingEvent,
  type TraceSummaryData,
} from "@langwatch/trace-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  EvaluationLoopMetrics,
  EvaluationLoopBlockReason,
} from "../../features/execution/services/evaluation-loop-metrics.service.ts";
import {
  createTraceEvaluationTrigger,
  detectCausalityLoop,
  detectFoldedCausalityLoop,
  isDispatchableTraceSpan,
} from "../trace-evaluation-trigger.subscriber.ts";

/** The summary wait and its bounds, pinned as literals so a silent change fails here. */
const SUMMARY_WAIT_MS = 30 * 60_000;

const logged = await vi.hoisted(async () => {
  const { createTestLogger } = await import("@langwatch/test-harness");
  return createTestLogger();
});

vi.mock("@langwatch/observability", async (importActual) => {
  const actual = await importActual<typeof Observability>();
  return { ...actual, createLogger: () => logged.logger };
});

/**
 * Spec: modules/evaluation/specs/trace-evaluation-trigger.feature
 * Causality loop guard prevents evaluation->evaluation cycles. Pins are
 * literals to prevent silent failures.
 */

function foldState(overrides: Partial<TraceSummaryData> = {}): TraceSummaryData {
  return {
    traceId: "trace-1",
    traceName: "",
    spanCount: 1,
    totalDurationMs: 100,
    computedIOSchemaVersion: "2025-12-18",
    computedInput: "hello",
    computedOutput: "world",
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
    outputFromRootSpan: false,
    outputSpanEndTimeMs: 0,
    blockedByGuardrail: false,
    rootSpanType: null,
    containsAi: false,
    topicId: null,
    subTopicId: null,
    annotationIds: [],
    containsPrompt: false,
    selectedPromptId: null,
    selectedPromptSpanId: null,
    selectedPromptStartTimeMs: null,
    lastUsedPromptId: null,
    lastUsedPromptVersionNumber: null,
    lastUsedPromptVersionId: null,
    lastUsedPromptSpanId: null,
    lastUsedPromptStartTimeMs: null,
    LastEventOccurredAt: 0,
    occurredAt: Date.now(),
    createdAt: Date.now(),
    updatedAt: Date.now(),
    attributes: { "langwatch.origin": "app" },
    ...overrides,
  };
}

function otlpSpan({
  spanId,
  name,
  attributes,
}: {
  spanId: string;
  name: string;
  attributes: OtlpKeyValue[];
}): OtlpSpan {
  return {
    traceId: "trace-1",
    spanId,
    parentSpanId: null,
    name,
    kind: 1,
    startTimeUnixNano: "1700000000000000000",
    endTimeUnixNano: "1700000001000000000",
    attributes,
    events: [],
    links: [],
    status: { code: null, message: null },
    flags: null,
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}

function spanEvent(
  options: {
    spanName?: string;
    attributes?: OtlpKeyValue[];
  } = {},
): TraceProcessingEvent {
  return {
    id: "event-1",
    aggregateId: "trace-1",
    aggregateType: "trace",
    tenantId: createTenantId("tenant-1"),
    createdAt: Date.now(),
    occurredAt: Date.now(),
    type: SPAN_RECEIVED_EVENT_TYPE,
    version: SPAN_RECEIVED_EVENT_VERSION_LATEST,
    data: {
      span: otlpSpan({
        spanId: "span-1",
        name: options.spanName ?? "openai.chat",
        attributes: options.attributes ?? [],
      }),
      resource: null,
      instrumentationScope: null,
      piiRedactionLevel: "STRICT",
    },
    metadata: { spanId: "span-1", traceId: "trace-1" },
  };
}

function originResolvedEvent(): TraceProcessingEvent {
  return {
    id: "event-2",
    aggregateId: "trace-1",
    aggregateType: "trace",
    tenantId: createTenantId("tenant-1"),
    createdAt: Date.now(),
    occurredAt: Date.now(),
    type: ORIGIN_RESOLVED_EVENT_TYPE,
    version: ORIGIN_RESOLVED_EVENT_VERSION_LATEST,
    data: { origin: "application", reason: "explicit" },
    metadata: { traceId: "trace-1" },
  };
}

function monitor(overrides: Partial<MonitorSummary> = {}): MonitorSummary {
  return {
    id: "check-1",
    checkType: "langevals/basic",
    name: "Monitor One",
    threadIdleTimeout: null,
    evaluator: null,
    ...overrides,
  };
}

class Dispatch {
  readonly sent: { data: ExecuteEvaluationCommandData }[] = [];

  constructor(private readonly behaviour: { throwsFor?: string } = {}) {}

  async send(data: ExecuteEvaluationCommandData): Promise<void> {
    if (this.behaviour.throwsFor === data.evaluatorId) throw new Error("queue is down");
    this.sent.push({ data });
  }
}

class LoopMetrics implements EvaluationLoopMetrics {
  readonly blocked: EvaluationLoopBlockReason[] = [];

  loopBlocked(reason: EvaluationLoopBlockReason): void {
    this.blocked.push(reason);
  }
}

function subscriber(options: {
  monitors?: MonitorSummary[];
  guardDisabled?: boolean;
  dispatch?: Dispatch;
  now?: () => number;
}) {
  const dispatch = options.dispatch ?? new Dispatch();
  const metrics = new LoopMetrics();
  const isEnabled = vi.fn(async () => options.guardDisabled ?? false);
  const listMonitors = vi.fn(async (_projectId: string) => options.monitors ?? [monitor()]);
  const folded: { state: TraceSummaryData | null } = { state: null };
  const lookups: { occurredAtMs?: number; widen?: boolean }[] = [];
  const trigger = createTraceEvaluationTrigger({
    // Parses its input as TraceService.findSummary does, so a refused id throws here too.
    findSummary: async (input) => {
      lookups.push(traceSummaryLookupInputSchema.parse(input));
      return folded.state;
    },
    featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled }),
    monitors: {
      getEnabledOnMessageMonitors: (projectId) =>
        listMonitors(projectId) as Promise<MonitorSummary[]>,
    },
    queueTraceEvaluation: (data) => dispatch.send(data),
    metrics,
    ...(options.now && { now: options.now }),
  });
  return { built: { trigger, folded }, dispatch, metrics, isEnabled, listMonitors, lookups };
}

/** Delivers one trace event to the trigger over the given folded summary. */
async function run(
  built: ReturnType<typeof subscriber>["built"],
  event: TraceProcessingEvent,
  state: TraceSummaryData,
): Promise<void> {
  built.folded.state = state;
  await built.trigger({
    tenantId: "tenant-1",
    traceId: "trace-1",
    event: {
      type: event.type,
      occurredAt: event.occurredAt,
      spanAttributes: isSpanReceivedEvent(event) ? event.data.span.attributes : undefined,
    },
  });
}

describe("createTraceEvaluationTrigger", () => {
  describe("given a span event whose trace id addresses no trace", () => {
    beforeEach(() => {
      logged.lines.length = 0;
    });

    /** @scenario "Evaluation's trace trigger skips a trace whose id addresses no trace" */
    it.each([
      ["an empty id", "", SPAN_RECEIVED_EVENT_TYPE, "evaluation_processing.traceEvaluationTrigger"],
      [
        "an id of NUL bytes",
        "\u0000\u0000",
        SPAN_RECEIVED_EVENT_TYPE,
        "evaluation_processing.traceEvaluationTrigger",
      ],
      [
        "an empty id on an origin resolution",
        "",
        ORIGIN_RESOLVED_EVENT_TYPE,
        "evaluation_processing.traceOriginEvaluationTrigger",
      ],
    ])(
      "reads no summary, queues nothing and completes on the first attempt for %s",
      async (_, traceId, type, consumer) => {
        const { built, dispatch, lookups } = subscriber({});
        built.folded.state = foldState();

        await built.trigger({
          tenantId: "tenant-1",
          traceId,
          event: { type, occurredAt: spanEvent().occurredAt },
        });

        expect(lookups).toEqual([]);
        expect(dispatch.sent).toEqual([]);
        expect(logged.lines.filter((line) => line.msg === BLANK_TRACE_ID_SKIPPED)).toEqual([
          expect.objectContaining({ level: 40, consumer, traceIdLength: traceId.length }),
        ]);
      },
    );
  });

  describe("given a span event", () => {
    describe("when the trigger reads the trace's summary", () => {
      it("anchors the lookup on the span's own time, never on now", async () => {
        const { built, lookups } = subscriber({});
        const event = spanEvent();

        await run(built, event, foldState());

        expect(lookups).toEqual([expect.objectContaining({ occurredAtMs: event.occurredAt })]);
      });
    });

    describe("when the trace's summary has not folded by the end of the settle", () => {
      /** @scenario "The evaluation trigger's lookup is anchored on the span and widens" */
      it("anchors on the span without narrowing the lookup", async () => {
        const { built, lookups } = subscriber({});
        const event = spanEvent();
        built.folded.state = null;

        await expect(
          built.trigger({
            tenantId: "tenant-1",
            traceId: "trace-1",
            event: { type: event.type, occurredAt: event.occurredAt },
          }),
        ).rejects.toBeInstanceOf(Error);

        expect(lookups).toEqual([
          {
            projectId: "tenant-1",
            traceId: "trace-1",
            occurredAtMs: event.occurredAt,
          },
        ]);
      });
    });
  });

  describe("given a trace whose summary has not folded", () => {
    const APPENDED_AT = 1_760_000_000_000;

    describe.each([
      ["a span event", SPAN_RECEIVED_EVENT_TYPE],
      ["an origin resolution", ORIGIN_RESOLVED_EVENT_TYPE],
    ])("when the trigger handles %s", (_label, type) => {
      const deliverAfter = async (waitedMs: number) => {
        const { built, dispatch } = subscriber({ now: () => APPENDED_AT + waitedMs });
        built.folded.state = null;
        const outcome = await built
          .trigger({
            tenantId: "tenant-1",
            traceId: "trace-1",
            // Back-dated, as a late origin or an imported span is: the wait counts from createdAt.
            event: { type, occurredAt: APPENDED_AT - 7 * 24 * 60 * 60_000, createdAt: APPENDED_AT },
          })
          .then(
            () => "completed" as const,
            (error: unknown) => error,
          );
        return { outcome, dispatch };
      };

      /** @scenario "A trace whose summary has not folded makes the trigger wait without failing" */
      it("throws a planned wait, not a failure, while within the wait", async () => {
        const { outcome, dispatch } = await deliverAfter(30_000);

        expect(outcome).toMatchObject({
          name: "TraceSummaryNotFoldedError",
          retryable: true,
          waiting: true,
        });
        expect(dispatch.sent).toEqual([]);
      });

      /** @scenario "The trigger looks for a lagging summary less often the longer it waits" */
      it.each([
        [1_000, 5_000],
        [30_000, 15_000],
        [4 * 60_000, 2 * 60_000],
        [20 * 60_000, 5 * 60_000],
        [SUMMARY_WAIT_MS, 5 * 60_000],
      ])("after %i ms of waiting names a delay of %i ms", async (waitedMs, retryAfterMs) => {
        const { outcome } = await deliverAfter(waitedMs);

        expect(outcome).toMatchObject({ waiting: true, retryAfterMs });
      });

      /** @scenario "A trace whose summary never folds completes once the wait is over" */
      it("completes without throwing past the wait and dispatches nothing", async () => {
        const { outcome, dispatch } = await deliverAfter(SUMMARY_WAIT_MS + 1);

        expect(outcome).toBe("completed");
        expect(dispatch.sent).toEqual([]);
      });
    });
  });

  describe("given a trace whose summary folded", () => {
    describe("when the trigger handles its span", () => {
      /** @scenario "A trace whose summary has folded is evaluated, however long it waited" */
      it("dispatches the evaluation", async () => {
        const { built, dispatch } = subscriber({});

        await run(built, spanEvent(), foldState());

        expect(dispatch.sent).toHaveLength(1);
      });

      /** @scenario "A trace whose summary has folded is evaluated, however long it waited" */
      it("dispatches the evaluation once the wait is over", async () => {
        const event = spanEvent();
        const { built, dispatch } = subscriber({
          now: () => event.createdAt + 2 * SUMMARY_WAIT_MS,
        });
        built.folded.state = foldState();

        await built.trigger({
          tenantId: "tenant-1",
          traceId: "trace-1",
          event: {
            type: event.type,
            occurredAt: event.occurredAt,
            createdAt: event.createdAt,
            spanAttributes: isSpanReceivedEvent(event) ? event.data.span.attributes : undefined,
          },
        });

        expect(dispatch.sent).toHaveLength(1);
      });
    });
  });

  describe("given an evaluator's own span", () => {
    describe("when the causality depth says the span came from an evaluation", () => {
      /**
       * @scenario "A span emitted by an evaluator never triggers another evaluation"
       * @scenario "Incoming span with causality_depth=1 does not trigger evaluations"
       * @scenario The composed loop guard refuses an evaluator's own span
       *
       * This is the money loop. An online evaluator's workflow emits spans;
       * those spans land on a trace; that trace would trigger the same
       * monitors, whose spans would trigger them again, forever.
       */
      it("blocks the dispatch and records the reason", async () => {
        const { built, dispatch, metrics } = subscriber({});

        await run(
          built,
          spanEvent({
            attributes: [{ key: "langwatch.reserved.causality_depth", value: { intValue: 1 } }],
          }),
          foldState(),
        );

        expect(dispatch.sent).toEqual([]);
        expect(metrics.blocked).toEqual(["depth_direct"]);
      });

      /** @scenario "A depth of zero is a fresh trace and still dispatches" */
      it("dispatches when the depth attribute is zero", async () => {
        const { built, dispatch, metrics } = subscriber({});

        await run(
          built,
          spanEvent({
            attributes: [{ key: "langwatch.reserved.causality_depth", value: { intValue: 0 } }],
          }),
          foldState(),
        );

        expect(dispatch.sent).toHaveLength(1);
        expect(metrics.blocked).toEqual([]);
      });
    });

    describe("when the operator has thrown the kill switch", () => {
      /**
       * @scenario "The loop guard has a system kill switch"
       *
       * The flag key is the one an operator types into the Ops UI, and its
       * uppercased form is the legacy environment override. A different
       * spelling is a switch that silently does nothing during an incident.
       */
      it("bypasses the guard for the system-scoped flag", async () => {
        const { built, dispatch, metrics, isEnabled } = subscriber({ guardDisabled: true });

        await run(
          built,
          spanEvent({
            attributes: [{ key: "langwatch.reserved.causality_depth", value: { intValue: 3 } }],
          }),
          foldState(),
        );

        expect(isEnabled).toHaveBeenCalledWith("ops_es_causality_loop_guard_disabled", {
          kind: "system",
        });
        expect(dispatch.sent).toHaveLength(1);
        expect(metrics.blocked).toEqual([]);
      });
    });
  });

  describe("given the depth attribute in each OTLP encoding", () => {
    describe("when the guard reads it", () => {
      /**
       * @scenario "The depth is read from any OTLP encoding"
       *
       * `AnyValue` is a union and the emitter picks the arm. A guard that only
       * understood `intValue` would let every string-encoded depth through,
       * which is the same as having no guard for that emitter.
       */
      it.each([
        ["intValue", { intValue: 2 }, "depth_direct"],
        ["stringValue", { stringValue: "1" }, "depth_direct"],
        ["doubleValue", { doubleValue: 4 }, "depth_direct"],
        ["a bare number", 7, "depth_direct"],
        ["a bare string", "3", "depth_direct"],
        ["zero", { intValue: 0 }, null],
        ["a negative depth", { intValue: -1 }, null],
        ["a non-numeric string", { stringValue: "deep" }, null],
      ])("reads %s", (_encoding, value, expected) => {
        expect(
          detectCausalityLoop({
            spanAttributes: [{ key: "langwatch.reserved.causality_depth", value }],
          }),
        ).toBe(expected);
      });

      /** @scenario "A span with no depth attribute is depth zero" */
      it.each([
        ["no attributes", []],
        ["a different attribute", [{ key: "gen_ai.request.model", value: { stringValue: "x" } }]],
        ["a null attribute list", null],
        ["an undefined attribute list", undefined],
      ])("treats %s as depth zero", (_shape, spanAttributes) => {
        expect(
          detectCausalityLoop({
            spanAttributes: spanAttributes as { key: string; value: unknown }[] | null,
          }),
        ).toBeNull();
      });

      /**
       * @scenario "The depth attribute key is a wire format"
       *
       * nlpgo stamps this exact key on every span it starts, from one baggage
       * entry. A rename on either side removes the guard without removing a
       * line of guard code.
       */
      it("reads only langwatch.reserved.causality_depth", () => {
        expect(
          detectCausalityLoop({
            spanAttributes: [{ key: "langwatch.causality_depth", value: { intValue: 5 } }],
          }),
        ).toBeNull();
      });
    });
  });

  describe("given a runaway trace", () => {
    describe("when the span count has reached the fold's processing cap", () => {
      /** @scenario "A trace past the processing cap stops being evaluated" */
      it("skips the dispatch at the cap and keeps dispatching below it", async () => {
        const atCap = subscriber({});
        await run(atCap.built, spanEvent(), foldState({ spanCount: MAX_PROCESSED_SPANS }));
        expect(atCap.dispatch.sent).toEqual([]);

        const belowCap = subscriber({});
        await run(belowCap.built, spanEvent(), foldState({ spanCount: MAX_PROCESSED_SPANS - 1 }));
        expect(belowCap.dispatch.sent).toHaveLength(1);
      });

      /** @scenario "The processing cap is the fold's own cap" */
      it("uses 512, the same number the summary fold stops deriving at", () => {
        expect(MAX_PROCESSED_SPANS).toBe(512);
      });
    });
  });

  describe("given a synthetic feedback span", () => {
    describe("when the relevance guard runs", () => {
      /**
       * @scenario "A synthetic event span never re-triggers evaluation"
       *
       * A thumbs-up posted through /api/track_event adds a span to the trace
       * but no new message content. Re-running every monitor for it charges a
       * customer for evaluating their own feedback.
       */
      it("refuses the event before it is enqueued", () => {
        const span = (name: string) => ({ span: { name, attributes: [] } });

        expect(isDispatchableTraceSpan(span(TRACK_EVENT_SPAN_NAME))).toBe(false);
        expect(TRACK_EVENT_SPAN_NAME).toBe("langwatch.track_event");
        expect(isDispatchableTraceSpan(span("openai.chat"))).toBe(true);
      });
    });
  });

  describe("given a project with enabled on-message monitors", () => {
    describe("when a trace is dispatched", () => {
      /**
       * @scenario "One evaluation command is sent per monitor"
       * @scenario The evaluation trigger composes from published services
       * @scenario The composed path dispatches one evaluation per monitor
       * @scenario The evaluation trigger names one monitor read
       * @scenario "An online run is filed under its evaluation's id"
       */
      it("sends a command per monitor with the monitor's own identity", async () => {
        const { built, dispatch } = subscriber({
          monitors: [
            monitor({ id: "check-1", name: "Monitor One" }),
            monitor({ id: "check-2", name: "Monitor Two", evaluator: { name: "Custom" } }),
          ],
        });

        await run(built, spanEvent(), foldState());

        expect(dispatch.sent.map((sent) => sent.data.evaluatorId)).toEqual(["check-1", "check-2"]);
        expect(dispatch.sent.map((sent) => sent.data.evaluatorName)).toEqual([
          "Monitor One",
          "Custom",
        ]);
        expect(dispatch.sent.every((sent) => sent.data.isGuardrail === false)).toBe(true);
      });

      /**
       * @scenario "Each evaluation gets its own identifier"
       *
       * The prefix is the application's `KSUID_RESOURCES.EVALUATION`, and it is
       * part of every evaluation id ever written.
       */
      it("mints an eval-prefixed id per command", async () => {
        const { built, dispatch } = subscriber({
          monitors: [monitor({ id: "check-1" }), monitor({ id: "check-2" })],
        });

        await run(built, spanEvent(), foldState());

        const ids = dispatch.sent.map((sent) => sent.data.evaluationId);
        expect(ids.every((id) => id.startsWith("eval_"))).toBe(true);
        expect(new Set(ids).size).toBe(2);
      });

      /** @scenario "The command carries the trace fields preconditions match on" */
      it("copies the fold state's metadata onto every command", async () => {
        const { built, dispatch } = subscriber({});

        await run(
          built,
          spanEvent(),
          foldState({
            containsErrorStatus: true,
            models: ["gpt-5-mini"],
            topicId: "topic-1",
            subTopicId: "subtopic-1",
            attributes: {
              "langwatch.origin": "app",
              "gen_ai.conversation.id": "thread-1",
              "langwatch.user_id": "user-1",
              "langwatch.customer_id": "customer-1",
              "langwatch.labels": '["a","b",3]',
              "langwatch.prompt_ids": "not json",
              "metadata.tier": "gold",
              "metadata.user_id": "reserved",
              "metadata.sdk_version": "reserved",
            },
          }),
        );

        expect(dispatch.sent[0]!.data).toMatchObject({
          tenantId: createTenantId("tenant-1"),
          traceId: "trace-1",
          threadId: "thread-1",
          userId: "user-1",
          customerId: "customer-1",
          labels: ["a", "b"],
          origin: "app",
          hasError: true,
          topicId: "topic-1",
          subTopicId: "subtopic-1",
          spanModels: ["gpt-5-mini"],
          customMetadata: { tier: "gold" },
          computedInput: "hello",
          computedOutput: "world",
        });
        expect(dispatch.sent[0]!.data.promptIds).toBeUndefined();
      });

      /** @scenario "The trigger sends an arrival beside the quiet command when the end rule reads arrivals" */
      it("sends a marked arrival beside the delayed thread command", async () => {
        const { built, dispatch } = subscriber({
          monitors: [monitor({ threadIdleTimeout: 1_800, endsOnArrival: true })],
        });

        await run(
          built,
          spanEvent(),
          foldState({
            attributes: { "langwatch.origin": "app", "gen_ai.conversation.id": "thread-1" },
          }),
        );

        expect(dispatch.sent.map((sent) => sent.data)).toEqual([
          expect.objectContaining({ threadIdleTimeout: 1_800, threadId: "thread-1" }),
          expect.objectContaining({ conversation: { stage: "arrival" }, threadId: "thread-1" }),
        ]);
        expect(dispatch.sent[1]!.data.threadIdleTimeout).toBeUndefined();
        expect(dispatch.sent[1]!.data.evaluationId).not.toBe(dispatch.sent[0]!.data.evaluationId);
      });

      /** @scenario "The trigger sends an arrival beside the quiet command when the end rule reads arrivals" */
      it("sends one command when the monitor does not end on arrival", async () => {
        const { built, dispatch } = subscriber({
          monitors: [monitor({ threadIdleTimeout: 1_800, endsOnArrival: false })],
        });

        await run(
          built,
          spanEvent(),
          foldState({
            attributes: { "langwatch.origin": "app", "gen_ai.conversation.id": "thread-1" },
          }),
        );

        expect(dispatch.sent).toHaveLength(1);
      });

      /** @scenario "The trigger sends a quiet end for each trace of the conversation" */
      it("sends a quiet end of its own beside the thread command for a conversation query", async () => {
        const { built, dispatch } = subscriber({
          monitors: [monitor({ threadIdleTimeout: 1_800, runsConversationQuery: true })],
        });

        await run(
          built,
          spanEvent(),
          foldState({
            attributes: { "langwatch.origin": "app", "gen_ai.conversation.id": "thread-1" },
          }),
        );

        expect(dispatch.sent.map((sent) => sent.data)).toEqual([
          expect.objectContaining({ threadIdleTimeout: 1_800, threadId: "thread-1" }),
          expect.objectContaining({
            threadIdleTimeout: 1_800,
            threadId: "thread-1",
            conversation: { stage: "ended" },
          }),
        ]);
        expect(dispatch.sent[0]!.data.conversation).toBeUndefined();
        expect(dispatch.sent[1]!.data.evaluationId).not.toBe(dispatch.sent[0]!.data.evaluationId);
      });

      /** @scenario "The trigger sends a quiet end for each trace of the conversation" */
      it("sends no quiet end for a trace outside any conversation", async () => {
        const { built, dispatch } = subscriber({
          monitors: [monitor({ threadIdleTimeout: 1_800, runsConversationQuery: true })],
        });

        await run(built, spanEvent(), foldState({ attributes: { "langwatch.origin": "app" } }));

        expect(dispatch.sent).toHaveLength(1);
      });

      /** @scenario "A monitor evaluation is dated by the evaluated trace's last span end" */
      it("stamps the span end, start plus duration, onto every command", async () => {
        const { built, dispatch } = subscriber({});
        const startedAt = Date.now() - 60_000;

        await run(built, spanEvent(), foldState({ occurredAt: startedAt, totalDurationMs: 2_500 }));

        expect(dispatch.sent[0]!.data.spanEndedAt).toBe(startedAt + 2_500);
      });

      /** @scenario "A summary with no span time leaves the evaluation dated as before" */
      it("leaves the span end out when the summary has no span time", async () => {
        const { built, dispatch } = subscriber({});

        await run(built, spanEvent(), foldState({ occurredAt: 0 }));

        expect(dispatch.sent[0]!.data.spanEndedAt).toBeUndefined();
      });

      /**
       * @scenario "One monitor's failed send does not stop the others"
       *
       * Each command is independent; a queue error for one evaluator must not
       * silently cancel every evaluator after it in the list.
       */
      it("keeps dispatching after a send throws", async () => {
        const dispatch = new Dispatch({ throwsFor: "check-1" });
        const { built } = subscriber({
          dispatch,
          monitors: [monitor({ id: "check-1" }), monitor({ id: "check-2" })],
        });

        await run(built, spanEvent(), foldState());

        expect(dispatch.sent.map((sent) => sent.data.evaluatorId)).toEqual(["check-2"]);
      });
    });
  });

  describe("given a project with no enabled monitors", () => {
    describe("when a trace is dispatched", () => {
      /** @scenario "A project with no monitors sends nothing" */
      it("sends no command", async () => {
        const { built, dispatch } = subscriber({ monitors: [] });

        await run(built, spanEvent(), foldState());

        expect(dispatch.sent).toEqual([]);
      });
    });

    describe("when the trigger handles a trace event", () => {
      /** @scenario "A project with no monitors does not read or wait for the trace summary" */
      it("never reads the trace summary", async () => {
        const { built, lookups } = subscriber({ monitors: [] });

        await run(built, spanEvent(), foldState());

        expect(lookups).toEqual([]);
      });

      /** @scenario "A project with no monitors does not read or wait for the trace summary" */
      it("completes on the first attempt when the summary has not folded", async () => {
        const { built, dispatch, lookups } = subscriber({ monitors: [] });
        built.folded.state = null;

        await expect(
          built.trigger({
            tenantId: "tenant-1",
            traceId: "trace-1",
            event: { type: SPAN_RECEIVED_EVENT_TYPE, occurredAt: 1 },
          }),
        ).resolves.toBeUndefined();

        expect(lookups).toEqual([]);
        expect(dispatch.sent).toEqual([]);
      });
    });
  });

  describe("given a project with enabled monitors", () => {
    describe("when the trigger dispatches a trace", () => {
      /** @scenario "One evaluation command is sent per monitor" */
      it("reads the project's monitors once", async () => {
        const { built, listMonitors } = subscriber({ monitors: [monitor()] });

        await run(built, spanEvent(), foldState());

        expect(listMonitors).toHaveBeenCalledTimes(1);
        expect(listMonitors).toHaveBeenCalledWith("tenant-1");
      });
    });
  });
});

function topicAssignedEvent(): TraceProcessingEvent {
  return {
    id: "event-topic",
    aggregateId: "trace-1",
    aggregateType: "trace",
    tenantId: createTenantId("tenant-1"),
    createdAt: Date.now(),
    occurredAt: Date.now(),
    type: TOPIC_ASSIGNED_EVENT_TYPE,
    version: TOPIC_ASSIGNED_EVENT_VERSION_LATEST,
    data: {
      topicId: null,
      topicName: null,
      subtopicId: null,
      subtopicName: null,
      isIncremental: false,
    },
    metadata: {},
  };
}

describe("createTraceEvaluationTrigger — origin, cutoff and processing-cap dispatch", () => {
  describe("when trace has explicit application origin", () => {
    /** @scenario "Evaluation trigger runs on traces with explicit application origin" */
    it("dispatches evaluation commands", async () => {
      const { built, dispatch, listMonitors } = subscriber({});

      await run(
        built,
        spanEvent(),
        foldState({ attributes: { "langwatch.origin": "application" } }),
      );

      expect(listMonitors).toHaveBeenCalledWith("tenant-1");
      expect(dispatch.sent).toHaveLength(1);
    });
  });

  describe("when trace has origin=evaluation (no longer hardcoded skip)", () => {
    /** @scenario "Evaluation trigger dispatches for any known origin (preconditions filter)" */
    it("dispatches normally — preconditions filter, not the subscriber", async () => {
      // Per user direction post-2026-05-11 plan-mode debate: origin is a
      // user-configurable precondition, not a hardcoded subscriber guard.
      // The depth signal (per-span) is the sole hard rule.
      const { built, dispatch } = subscriber({});

      await run(
        built,
        spanEvent(),
        foldState({ attributes: { "langwatch.origin": "evaluation" } }),
      );

      expect(dispatch.sent).toHaveLength(1);
    });
  });

  describe("when the deferred fallback resolves the origin of a trace that started over an hour ago", () => {
    const HOUR = 60 * 60 * 1000;
    const lateResolution = (createdAt: number) => ({
      type: ORIGIN_RESOLVED_EVENT_TYPE,
      occurredAt: Date.now() - 2 * HOUR,
      createdAt,
      origin: "application",
    });

    /** @scenario "A late application mark is scored before the summary has folded it" */
    it("dispatches one evaluation per monitor, carrying the resolved origin", async () => {
      const { built, dispatch } = subscriber({});
      built.folded.state = foldState({ attributes: {}, occurredAt: Date.now() - 2 * HOUR });

      await built.trigger({
        tenantId: "tenant-1",
        traceId: "trace-1",
        event: lateResolution(Date.now()),
      });

      expect(dispatch.sent).toHaveLength(1);
      expect(dispatch.sent[0]?.data.origin).toBe("application");
    });

    /** @scenario "A replayed late application mark scores nothing" */
    it("dispatches nothing when the same event is delivered again a day after it was written", async () => {
      const { built, dispatch } = subscriber({});
      built.folded.state = foldState({ attributes: {}, occurredAt: Date.now() - 2 * HOUR });

      await built.trigger({
        tenantId: "tenant-1",
        traceId: "trace-1",
        event: lateResolution(Date.now() - 24 * HOUR - 1),
      });

      expect(dispatch.sent).toEqual([]);
    });
  });

  describe("when the origin of a trace that arrived just within the limit is settled after it", () => {
    const LIMIT = 72 * 60 * 60 * 1000;
    const MINUTE = 60 * 1000;

    /** @scenario "A trace whose origin is settled after it passed the limit is still queued" */
    it.each([
      { arrived: "a minute within the limit", early: MINUTE, queuedFor: 0, sent: 1 },
      { arrived: "a minute within it, then queued", early: MINUTE, queuedFor: 2 * MINUTE, sent: 1 },
      {
        arrived: "a minute within it, its last span past it",
        early: MINUTE,
        queuedFor: 0,
        lastSpanAfter: 2 * MINUTE,
        sent: 1,
      },
      {
        arrived: "a minute within it, then queued until its last span came past it",
        early: MINUTE,
        queuedFor: 2 * MINUTE,
        lastSpanAfter: 3 * MINUTE,
        firstArrivalKnown: true,
        sent: 1,
      },
      { arrived: "a minute past the limit", early: -MINUTE, queuedFor: 0, sent: 0 },
    ])(
      "sends $sent when it arrived $arrived",
      async ({ early, queuedFor, lastSpanAfter = 0, firstArrivalKnown = false, sent }) => {
        const now = Date.now();
        const arrivedAt = now - 5 * MINUTE;
        const startedAt = arrivedAt - LIMIT + early;
        const { built, dispatch } = subscriber({});

        built.folded.state = foldState({
          attributes: { "langwatch.origin": "application" },
          occurredAt: startedAt,
          createdAt: arrivedAt + queuedFor,
          LastEventOccurredAt: arrivedAt + lastSpanAfter,
          ...(firstArrivalKnown && { firstSpanArrivedAt: arrivedAt }),
        });
        await built.trigger({
          tenantId: "tenant-1",
          traceId: "trace-1",
          event: { type: ORIGIN_RESOLVED_EVENT_TYPE, occurredAt: startedAt, createdAt: now },
        });

        expect(dispatch.sent).toHaveLength(sent);
      },
    );
  });

  describe("when old trace events are delivered to the trigger again", () => {
    const HOUR = 60 * 60 * 1000;
    const TYPES = [SPAN_RECEIVED_EVENT_TYPE, ORIGIN_RESOLVED_EVENT_TYPE];

    /** Delivers one event on a trace that started `startedAt`, its summary just rebuilt. */
    async function deliver(input: {
      startedAt: number;
      event: { type: string; occurredAt: number; createdAt?: number };
    }) {
      const { built, dispatch } = subscriber({});
      built.folded.state = foldState({
        attributes: { "langwatch.origin": "application" },
        occurredAt: input.startedAt,
        createdAt: Date.now(),
      });
      await built.trigger({ tenantId: "tenant-1", traceId: "trace-1", event: input.event });
      return dispatch.sent.length;
    }

    /** @scenario "A trace event delivered more than a day after it was written starts no evaluation" */
    it.each(TYPES)("dispatches nothing for a %s written over 24 hours ago", async (type) => {
      const writtenAt = Date.now() - 24 * HOUR - 1;
      const event = { type, occurredAt: writtenAt, createdAt: writtenAt };

      expect(await deliver({ startedAt: writtenAt - HOUR, event })).toBe(0);
    });

    /** @scenario "A project's stored trace history delivered to the trigger again starts no evaluation" */
    it("dispatches nothing for any event of a stored history", async () => {
      const ages = [25, 48, 7 * 24, 30 * 24, 180 * 24];
      const sent = await Promise.all(
        TYPES.flatMap((type) =>
          ages.map((hours) => {
            const writtenAt = Date.now() - hours * HOUR;
            const event = { type, occurredAt: writtenAt, createdAt: writtenAt };
            return deliver({ startedAt: writtenAt, event });
          }),
        ),
      );

      expect(sent).toEqual(sent.map(() => 0));
    });

    /** @scenario "A trace event from the previous release, without its write time, is judged by its arrival" */
    it("judges an event without a write time by when it arrived", async () => {
      const arriving = (arrivedAt: number) =>
        deliver({
          startedAt: arrivedAt - 30 * HOUR,
          event: { type: SPAN_RECEIVED_EVENT_TYPE, occurredAt: arrivedAt },
        });

      expect(await arriving(Date.now())).toBe(1);
      expect(await arriving(Date.now() - 24 * HOUR - 1)).toBe(0);
    });
  });

  describe("when trace has no origin", () => {
    /** @scenario "Evaluation trigger skips traces with empty origin and no SDK info" */
    it("returns early without dispatching evaluations", async () => {
      const { built, dispatch } = subscriber({});

      await run(built, spanEvent(), foldState({ attributes: {} }));

      expect(dispatch.sent).toEqual([]);
    });
  });

  describe("when the event is a derived enrichment (topic assignment)", () => {
    /** @scenario a topic assignment does not re-run evaluations */
    /** @scenario "A topic assignment on a recent trace starts no evaluation" */
    it("does not dispatch evaluations", async () => {
      const { built, dispatch } = subscriber({});

      await run(
        built,
        topicAssignedEvent(),
        foldState({ attributes: { "langwatch.origin": "application" } }),
      );

      expect(dispatch.sent).toEqual([]);
    });
  });

  describe("when the trace is older than the evaluation cutoff", () => {
    /** @scenario evaluations do not re-run for a trace older than the cutoff */
    it("does not dispatch even on a genuine new span", async () => {
      const { built, dispatch } = subscriber({});
      const state = foldState({
        attributes: { "langwatch.origin": "application" },
        occurredAt: Date.now() - 73 * 60 * 60 * 1000,
      });

      await run(built, spanEvent(), state);

      expect(dispatch.sent).toEqual([]);
    });

    /** @scenario a new span on a recent trace re-runs evaluations */
    it("dispatches for a recent trace", async () => {
      const { built, dispatch } = subscriber({});
      const state = foldState({
        attributes: { "langwatch.origin": "application" },
        occurredAt: Date.now(),
      });

      await run(built, spanEvent(), state);

      expect(dispatch.sent).toHaveLength(1);
    });
  });

  describe("when the trace exceeds the processing cap", () => {
    /** @scenario Evaluations run for a trace under the processing cap */
    it("dispatches evaluations for a trace just under the cap", async () => {
      const { built, dispatch } = subscriber({});
      const state = foldState({
        attributes: { "langwatch.origin": "application" },
        spanCount: MAX_PROCESSED_SPANS - 1,
        occurredAt: Date.now(),
      });

      await run(built, spanEvent(), state);

      expect(dispatch.sent).toHaveLength(1);
    });

    /** @scenario Evaluations are skipped for a trace over the processing cap */
    it("skips evaluation dispatch once the trace passes the cap (span still stored elsewhere)", async () => {
      const { built, dispatch } = subscriber({});
      const state = foldState({
        attributes: { "langwatch.origin": "application" },
        spanCount: MAX_PROCESSED_SPANS,
        occurredAt: Date.now(),
      });

      await run(built, spanEvent(), state);

      expect(dispatch.sent).toEqual([]);
    });
  });
});

describe("detectCausalityLoop (pure) — verbatim spec titles", () => {
  /** @scenario Incoming span with no causality_depth attribute is treated as depth 0 */
  it("returns null when no causality_depth attribute is present", () => {
    const reason = detectCausalityLoop({
      spanAttributes: [{ key: "service.name", value: { stringValue: "x" } }],
    });
    expect(reason).toBeNull();
  });
});

describe("detectFoldedCausalityLoop (pure) — the deferred-origin path", () => {
  it("returns depth_fold when the fold state carries a depth >= 1", () => {
    const reason = detectFoldedCausalityLoop({
      foldState: { attributes: { "langwatch.reserved.causality_depth": "1" } },
    });
    expect(reason).toBe("depth_fold");
  });

  it("returns null when the folded depth is 0", () => {
    const reason = detectFoldedCausalityLoop({
      foldState: { attributes: { "langwatch.reserved.causality_depth": "0" } },
    });
    expect(reason).toBeNull();
  });

  it("returns null when no causality depth was ever folded", () => {
    const reason = detectFoldedCausalityLoop({ foldState: { attributes: {} } });
    expect(reason).toBeNull();
  });
});

describe("createTraceEvaluationTrigger — the deferred-origin loop guard", () => {
  /** @scenario "A trace already produced by the evaluator does not start another evaluation round" */
  it("skips dispatch on origin_resolved when the fold carries a causality depth", async () => {
    const { built, dispatch, metrics } = subscriber({});
    const state = foldState({
      attributes: {
        "langwatch.origin": "evaluation",
        "langwatch.reserved.causality_depth": "1",
      },
    });

    await run(built, originResolvedEvent(), state);

    expect(dispatch.sent).toEqual([]);
    expect(metrics.blocked).toEqual(["depth_fold"]);
  });

  /** @scenario "A manual evaluation run marks the customer trace it ran against" */
  it("skips a customer-origin trace once the evaluator's own spans folded a depth into it", async () => {
    const { built, dispatch, metrics } = subscriber({});
    const state = foldState({
      attributes: {
        "langwatch.origin": "application",
        "langwatch.reserved.causality_depth": "1",
      },
    });

    await run(built, originResolvedEvent(), state);

    expect(dispatch.sent).toEqual([]);
    expect(metrics.blocked).toEqual(["depth_fold"]);
  });

  /** @scenario "An ordinary trace still starts its evaluations when its origin settles late" */
  it("dispatches on origin_resolved when the fold carries no causality depth", async () => {
    const { built, dispatch } = subscriber({});
    const state = foldState({ attributes: { "langwatch.origin": "application" } });

    await run(built, originResolvedEvent(), state);

    expect(dispatch.sent).toHaveLength(1);
  });
});

describe("createTraceEvaluationTrigger — causality depth (handler-level)", () => {
  describe("given a span carrying causality_depth", () => {
    /** @scenario Incoming span with causality_depth=0 still triggers evaluations */
    it("dispatches when inbound span has causality_depth=0", async () => {
      const { built, dispatch } = subscriber({});
      const state = foldState({ attributes: { "langwatch.origin": "application" } });
      const event = spanEvent({
        attributes: [{ key: "langwatch.reserved.causality_depth", value: { intValue: 0 } }],
      });

      await run(built, event, state);

      expect(dispatch.sent).toHaveLength(1);
    });

    /** @scenario LANGWATCH_DISABLE_CAUSALITY_LOOP_GUARD bypasses depth check */
    it("bypasses the depth check when the kill-switch flag is enabled", async () => {
      const { built, dispatch } = subscriber({ guardDisabled: true });
      const state = foldState({ attributes: { "langwatch.origin": "application" } });
      const event = spanEvent({
        attributes: [{ key: "langwatch.reserved.causality_depth", value: { intValue: 5 } }],
      });

      await run(built, event, state);

      expect(dispatch.sent).toHaveLength(1);
    });
  });
});

/**
 * The origin guards read trace's fold, so they run in the handler; only the synthetic-span
 * check reads the span alone, and runs before the job is enqueued.
 */
describe("traceEvaluationTrigger guards", () => {
  const withOrigin = (overrides: Partial<TraceSummaryData> = {}) =>
    foldState({ attributes: { "langwatch.origin": "application" }, ...overrides });

  const shouldDispatch = async ({
    event,
    state,
  }: {
    event: TraceProcessingEvent;
    state: TraceSummaryData;
  }): Promise<boolean> => {
    const { built, dispatch } = subscriber({});
    await run(built, event, state);
    return dispatch.sent.length > 0;
  };

  describe("given a trace with a resolved origin", () => {
    /** @scenario "The origin guard admits a genuine message event" */
    it("agrees to react to a recent span event", async () => {
      expect(await shouldDispatch({ event: spanEvent(), state: withOrigin() })).toBe(true);
    });

    /** @scenario "The origin guard declines a non-message event" */
    it("declines a topic-assigned event", async () => {
      expect(await shouldDispatch({ event: topicAssignedEvent(), state: withOrigin() })).toBe(
        false,
      );
    });

    /** @scenario "The evaluation trigger declines a synthetic span before enqueue" */
    it("declines a synthetic span", () => {
      const synthetic = spanEvent({ spanName: TRACK_EVENT_SPAN_NAME });
      if (!isSpanReceivedEvent(synthetic)) throw new Error("spanEvent builds a span event");
      expect(isDispatchableTraceSpan(synthetic.data)).toBe(false);
    });

    /** @scenario "The evaluation trigger dispatches nothing past the span processing cap" */
    it("dispatches no evaluation once the span count reaches the processing cap", async () => {
      const atCap = withOrigin({ spanCount: MAX_PROCESSED_SPANS });
      const { built, dispatch } = subscriber({});
      await run(built, spanEvent(), atCap);
      expect(dispatch.sent).toEqual([]);

      // A coalesced batch can jump the span count clean past the cap without
      // ever landing on it, so the guard is `>=`, not `===`.
      const pastCap = withOrigin({ spanCount: MAX_PROCESSED_SPANS + 1 });
      const { built: builtPast, dispatch: dispatchPast } = subscriber({});
      await run(builtPast, spanEvent(), pastCap);
      expect(dispatchPast.sent).toEqual([]);

      const belowCap = withOrigin({ spanCount: MAX_PROCESSED_SPANS - 1 });
      const { built: builtBelow, dispatch: dispatchBelow } = subscriber({});
      await run(builtBelow, spanEvent(), belowCap);
      expect(dispatchBelow.sent).toHaveLength(1);
    });
  });

  describe("given a trace whose origin is unresolved", () => {
    /** @scenario "The origin guard declines a trace with no resolved origin" */
    it("declines a span event", async () => {
      expect(
        await shouldDispatch({ event: spanEvent(), state: foldState({ attributes: {} }) }),
      ).toBe(false);
    });
  });
});
