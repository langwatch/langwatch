import { createTenantId, type TriggerContext } from "@langwatch/eventing";
import { type OtlpSpan } from "@langwatch/otlp/trace-request";
import {
  SPAN_RECEIVED_EVENT_TYPE,
  SPAN_RECEIVED_EVENT_VERSION_LATEST,
  TOPIC_ASSIGNED_EVENT_TYPE,
  TOPIC_ASSIGNED_EVENT_VERSION_LATEST,
  type TraceSummaryData,
  type SpanReceivedEvent,
  type TraceProcessingEvent,
} from "@langwatch/trace-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { customEvaluationAttributes } from "../../rules/langwatch-evaluation-custom.rules.ts";
import {
  type CustomEvaluationSyncSubscriberDeps,
  hasSyncableEvaluations,
} from "../trace-custom-evaluation-sync.subscriber.ts";
import { createCustomEvaluationSyncHandler } from "./trace-span-event.fixtures.ts";

function makeOtlpSpan(evalPayloads: Record<string, unknown>[]): OtlpSpan {
  return {
    traceId: "aaaa0000000000000000000000000001",
    spanId: "bbbb000000000001",
    parentSpanId: null,
    name: "main",
    kind: 1,
    startTimeUnixNano: "1700000000000000000",
    endTimeUnixNano: "1700000001000000000",
    attributes: [],
    events: evalPayloads.map((payload) => ({
      timeUnixNano: "1700000000500000000",
      name: "langwatch.evaluation.custom",
      attributes: [
        {
          key: "json_encoded_event",
          value: { stringValue: JSON.stringify(payload) },
        },
      ],
    })),
    links: [],
    status: { code: null, message: null },
    flags: null,
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}

function createFoldState(overrides: Partial<TraceSummaryData> = {}): TraceSummaryData {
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
    attributes: {},
    ...overrides,
  };
}

function createSpanReceivedEvent(
  span: OtlpSpan,
  overrides: Partial<SpanReceivedEvent> = {},
): SpanReceivedEvent {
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
      span,
      resource: null,
      instrumentationScope: null,
      piiRedactionLevel: "STRICT",
    },
    metadata: { spanId: "span-1", traceId: "trace-1" },
    ...overrides,
  };
}

function createNonSpanEvent(): TraceProcessingEvent {
  return {
    id: "event-1",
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

function createContext(state: TraceSummaryData): TriggerContext<TraceSummaryData> {
  return {
    tenantId: "tenant-1",
    aggregateId: "trace-1",
    state,
  };
}

/** The canonical attributes of every older event on the span whose payload reads. */
function canonicalAttributesOfSpan(span: OtlpSpan): Record<string, string>[] {
  return span.events.flatMap((event) => {
    const value = event.attributes.find((attr) => attr.key === "json_encoded_event")?.value;
    const payload = value && "stringValue" in value ? value.stringValue : undefined;
    return typeof payload === "string"
      ? customEvaluationAttributes({ traceId: span.traceId, payload })
      : [];
  });
}

describe("customEvaluationAttributes", () => {
  describe("when span has evaluation events", () => {
    /** @scenario "The older SDK event is rewritten into the standard event's attributes" */
    it("rewrites the payload into gen_ai.evaluation.result attributes", () => {
      const span = makeOtlpSpan([{ name: "toxicity", score: 0.1, passed: true }]);

      const result = canonicalAttributesOfSpan(span);

      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        "gen_ai.evaluation.name": "toxicity",
        "gen_ai.evaluation.score.value": "0.1",
        "langwatch.evaluation.passed": "true",
        "langwatch.evaluation.id": expect.stringMatching(/^eval_md5_[a-f0-9]{32}$/),
      });
    });
  });

  describe("when the SDK writes null for every field the caller left out", () => {
    it("keeps the evaluation and leaves the null fields out", () => {
      const span = makeOtlpSpan([
        {
          evaluation_id: "eval_1",
          span_id: "bbbb000000000001",
          name: "correctness",
          type: "custom",
          is_guardrail: null,
          status: "processed",
          passed: true,
          score: 1,
          label: "correct",
          details: null,
          error: null,
          timestamps: null,
        },
      ]);

      const result = canonicalAttributesOfSpan(span);

      expect(result).toEqual([
        {
          "gen_ai.evaluation.name": "correctness",
          "gen_ai.evaluation.score.value": "1",
          "gen_ai.evaluation.score.label": "correct",
          "langwatch.evaluation.id": "eval_1",
          "langwatch.evaluation.type": "custom",
          "langwatch.evaluation.status": "processed",
          "langwatch.evaluation.passed": "true",
        },
      ]);
    });
  });

  describe("when span has no evaluation events", () => {
    it("returns empty array", () => {
      const span = makeOtlpSpan([]);
      span.events = [];

      expect(canonicalAttributesOfSpan(span)).toHaveLength(0);
    });
  });

  describe("when json_encoded_event is malformed", () => {
    /** @scenario "An older SDK event whose payload does not parse is no evaluation" */
    it("skips the malformed event", () => {
      const span = {
        ...makeOtlpSpan([]),
        events: [
          {
            timeUnixNano: "1700000000500000000",
            name: "langwatch.evaluation.custom",
            attributes: [{ key: "json_encoded_event", value: { stringValue: "not json" } }],
          },
        ],
      };

      expect(canonicalAttributesOfSpan(span)).toHaveLength(0);
    });
  });

  describe("when evaluation is missing name field", () => {
    /** @scenario "An older SDK event whose payload does not parse is no evaluation" */
    it("filters it out", () => {
      const span = makeOtlpSpan([{ score: 0.5 }]);

      expect(canonicalAttributesOfSpan(span)).toHaveLength(0);
    });
  });
});

describe("traceCustomEvaluationSync subscriber", () => {
  let deps: CustomEvaluationSyncSubscriberDeps;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.now());
    deps = {
      reportEvaluation: vi.fn().mockResolvedValue(undefined),
      // Stands in for Evaluation's own slug rule, which this subscriber now
      // takes as an injected dependency rather than importing.
      deriveEvaluatorId: vi.fn(
        (name: string) => `customeval_${name.toLowerCase().replaceAll(" ", "_")}`,
      ),
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("when event is not a SpanReceivedEvent", () => {
    it("does not dispatch any commands", async () => {
      const handler = createCustomEvaluationSyncHandler(deps);
      const state = createFoldState();

      await handler(createNonSpanEvent(), createContext(state));

      expect(deps.reportEvaluation).not.toHaveBeenCalled();
    });
  });

  describe("when span has no evaluation events", () => {
    it("does not dispatch any commands", async () => {
      const handler = createCustomEvaluationSyncHandler(deps);
      const span = makeOtlpSpan([]);
      span.events = [];

      await handler(createSpanReceivedEvent(span), createContext(createFoldState()));

      expect(deps.reportEvaluation).not.toHaveBeenCalled();
    });
  });

  describe("when span has evaluation events", () => {
    /** @scenario "An SDK-reported evaluation reaches Evaluation's own command" */
    it("dispatches reportEvaluation for each evaluation", async () => {
      const handler = createCustomEvaluationSyncHandler(deps);
      const span = makeOtlpSpan([
        { name: "toxicity", score: 0.1, passed: true },
        { name: "relevance", score: 0.9, passed: true, label: "good" },
      ]);

      await handler(createSpanReceivedEvent(span), createContext(createFoldState()));

      expect(deps.reportEvaluation).toHaveBeenCalledTimes(2);
    });

    it("uses deterministic evaluation IDs based on MD5 hash", async () => {
      const handler = createCustomEvaluationSyncHandler(deps);
      const span = makeOtlpSpan([{ name: "toxicity", score: 0.1 }]);

      await handler(createSpanReceivedEvent(span), createContext(createFoldState()));

      const call = vi.mocked(deps.reportEvaluation).mock.calls[0]![0];
      expect(call.evaluationId).toMatch(/^eval_md5_[a-f0-9]{32}$/);
    });

    /** @scenario "An SDK-reported evaluation reaches Evaluation's own command" */
    it("derives the evaluator ID from the injected slug rule, verbatim", async () => {
      const handler = createCustomEvaluationSyncHandler(deps);
      const span = makeOtlpSpan([{ name: "My Custom Eval", score: 0.5 }]);

      await handler(createSpanReceivedEvent(span), createContext(createFoldState()));

      // The rule is handed the evaluation's NAME and its answer is used
      // unchanged: a subscriber that reformatted it would re-key every custom
      // evaluator the SDK reports.
      expect(deps.deriveEvaluatorId).toHaveBeenCalledWith("My Custom Eval");
      const call = vi.mocked(deps.reportEvaluation).mock.calls[0]![0];
      expect(call.evaluatorId).toBe("customeval_my_custom_eval");
    });

    it("sets evaluatorType to 'custom'", async () => {
      const handler = createCustomEvaluationSyncHandler(deps);
      const span = makeOtlpSpan([{ name: "toxicity", score: 0.1 }]);

      await handler(createSpanReceivedEvent(span), createContext(createFoldState()));

      const call = vi.mocked(deps.reportEvaluation).mock.calls[0]![0];
      expect(call.evaluatorType).toBe("custom");
    });

    it("sets traceId from the aggregate ID", async () => {
      const handler = createCustomEvaluationSyncHandler(deps);
      const span = makeOtlpSpan([{ name: "toxicity", score: 0.1 }]);

      await handler(createSpanReceivedEvent(span), createContext(createFoldState()));

      const call = vi.mocked(deps.reportEvaluation).mock.calls[0]![0];
      expect(call.traceId).toBe("trace-1");
    });

    it("passes score, passed, label, details, and status to reportEvaluation", async () => {
      const handler = createCustomEvaluationSyncHandler(deps);
      const span = makeOtlpSpan([
        {
          name: "toxicity",
          score: 0.1,
          passed: true,
          label: "safe",
          details: "No toxic content found",
          status: "processed",
        },
      ]);

      await handler(createSpanReceivedEvent(span), createContext(createFoldState()));

      const call = vi.mocked(deps.reportEvaluation).mock.calls[0]![0];
      expect(call.score).toBe(0.1);
      expect(call.passed).toBe(true);
      expect(call.label).toBe("safe");
      expect(call.details).toBe("No toxic content found");
      expect(call.status).toBe("processed");
    });

    it("defaults status to 'processed' when not provided and no error", async () => {
      const handler = createCustomEvaluationSyncHandler(deps);
      const span = makeOtlpSpan([{ name: "toxicity", score: 0.1 }]);

      await handler(createSpanReceivedEvent(span), createContext(createFoldState()));

      const call = vi.mocked(deps.reportEvaluation).mock.calls[0]![0];
      expect(call.status).toBe("processed");
    });

    it("drops the verdict when the evaluation reports an error", async () => {
      const handler = createCustomEvaluationSyncHandler(deps);
      const span = makeOtlpSpan([
        {
          name: "toxicity",
          score: 0.1,
          passed: false,
          label: "bad",
          error: { message: "provider timeout" },
        },
      ]);

      await handler(createSpanReceivedEvent(span), createContext(createFoldState()));

      const call = vi.mocked(deps.reportEvaluation).mock.calls[0]![0];
      expect(call.status).toBe("error");
      expect(call.passed).toBeNull();
      expect(call.score).toBeNull();
      expect(call.label).toBeNull();
      expect(call.error).toBe("provider timeout");
    });

    it("uses provided evaluation_id when present", async () => {
      const handler = createCustomEvaluationSyncHandler(deps);
      const span = makeOtlpSpan([{ evaluation_id: "my-eval-1", name: "toxicity", score: 0.1 }]);

      await handler(createSpanReceivedEvent(span), createContext(createFoldState()));

      const call = vi.mocked(deps.reportEvaluation).mock.calls[0]![0];
      expect(call.evaluationId).toBe("my-eval-1");
    });

    it("uses provided evaluator_id when present", async () => {
      const handler = createCustomEvaluationSyncHandler(deps);
      const span = makeOtlpSpan([{ evaluator_id: "my-evaluator", name: "toxicity", score: 0.1 }]);

      await handler(createSpanReceivedEvent(span), createContext(createFoldState()));

      const call = vi.mocked(deps.reportEvaluation).mock.calls[0]![0];
      expect(call.evaluatorId).toBe("my-evaluator");
    });

    it("passes occurredAt from the event", async () => {
      const handler = createCustomEvaluationSyncHandler(deps);
      const span = makeOtlpSpan([{ name: "toxicity", score: 0.1 }]);
      const eventOccurredAt = Date.now();
      const event = createSpanReceivedEvent(span, {
        occurredAt: eventOccurredAt,
      } as any);

      await handler(event, createContext(createFoldState()));

      const call = vi.mocked(deps.reportEvaluation).mock.calls[0]![0];
      expect(call.occurredAt).toBe(eventOccurredAt);
    });
  });

  describe("when a span reports one evaluation twice", () => {
    /** @scenario "Reports of one evaluation in one request or span keep the order they were sent in" */
    it("times the second report after the first, and alike on every delivery", async () => {
      const handler = createCustomEvaluationSyncHandler(deps);
      const span = makeOtlpSpan([
        { evaluation_id: "eval-1", name: "toxicity", passed: false },
        { evaluation_id: "eval-2", name: "relevance", passed: true },
        { evaluation_id: "eval-1", name: "toxicity", passed: true },
      ]);
      const event = createSpanReceivedEvent(span);

      await handler(event, createContext(createFoldState()));
      await handler(event, createContext(createFoldState()));

      const delivery = [
        ["eval-1", false, event.occurredAt],
        ["eval-2", true, event.occurredAt],
        ["eval-1", true, event.occurredAt + 1],
      ];
      expect(
        vi
          .mocked(deps.reportEvaluation)
          .mock.calls.map(([report]) => [report.evaluationId, report.passed, report.occurredAt]),
      ).toEqual([...delivery, ...delivery]);
    });
  });

  describe("when event is too old", () => {
    it("skips processing", async () => {
      const handler = createCustomEvaluationSyncHandler(deps);
      const span = makeOtlpSpan([{ name: "toxicity", score: 0.1 }]);
      const oldEvent = createSpanReceivedEvent(span, {
        occurredAt: Date.now() - 2 * 60 * 60 * 1000,
      } as any);

      await handler(oldEvent, createContext(createFoldState()));

      expect(deps.reportEvaluation).not.toHaveBeenCalled();
    });
  });

  describe("when evaluation has error info", () => {
    it("sets status to 'error' and passes error message", async () => {
      const handler = createCustomEvaluationSyncHandler(deps);
      const span = makeOtlpSpan([
        {
          name: "toxicity",
          status: "error",
          error: { message: "Evaluation failed" },
        },
      ]);

      await handler(createSpanReceivedEvent(span), createContext(createFoldState()));

      const call = vi.mocked(deps.reportEvaluation).mock.calls[0]![0];
      expect(call.status).toBe("error");
      expect(call.error).toBe("Evaluation failed");
    });
  });

  describe("when a single evaluation command fails", () => {
    it("continues processing remaining evaluations then re-throws", async () => {
      deps.reportEvaluation = vi
        .fn()
        .mockRejectedValueOnce(new Error("network error"))
        .mockResolvedValueOnce(undefined);

      const handler = createCustomEvaluationSyncHandler(deps);
      const span = makeOtlpSpan([
        { name: "toxicity", score: 0.1 },
        { name: "relevance", score: 0.9 },
      ]);

      await expect(
        handler(createSpanReceivedEvent(span), createContext(createFoldState())),
      ).rejects.toThrow("network error");

      expect(deps.reportEvaluation).toHaveBeenCalledTimes(2);
    });
  });

  describe("when the same span is processed twice", () => {
    it("produces the same evaluation ID both times (idempotent)", async () => {
      const handler = createCustomEvaluationSyncHandler(deps);
      const span = makeOtlpSpan([{ name: "toxicity", score: 0.1 }]);
      const event = createSpanReceivedEvent(span);

      await handler(event, createContext(createFoldState()));
      await handler(event, createContext(createFoldState()));

      const id1 = vi.mocked(deps.reportEvaluation).mock.calls[0]![0].evaluationId;
      const id2 = vi.mocked(deps.reportEvaluation).mock.calls[1]![0].evaluationId;
      expect(id1).toBe(id2);
    });
  });

  describe("when evaluation has is_guardrail flag", () => {
    it("passes isGuardrail to reportEvaluation command", async () => {
      const handler = createCustomEvaluationSyncHandler(deps);
      const span = makeOtlpSpan([{ name: "content filter", score: 1.0, is_guardrail: true }]);

      await handler(createSpanReceivedEvent(span), createContext(createFoldState()));

      const call = vi.mocked(deps.reportEvaluation).mock.calls[0]![0];
      expect(call.isGuardrail).toBe(true);
    });
  });

  describe("when deciding whether an event is syncable", () => {
    describe("when span carries evaluation events", () => {
      it("returns true", () => {
        const span = makeOtlpSpan([{ name: "quality", score: 0.9 }]);

        expect(hasSyncableEvaluations(createSpanReceivedEvent(span).data)).toBe(true);
      });
    });

    describe("when span has no evaluation events", () => {
      it("returns false", () => {
        const span = makeOtlpSpan([]);

        expect(hasSyncableEvaluations(createSpanReceivedEvent(span).data)).toBe(false);
      });
    });
  });
});
