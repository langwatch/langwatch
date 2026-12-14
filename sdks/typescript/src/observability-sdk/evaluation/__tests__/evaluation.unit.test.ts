import { context, trace, type ContextManager } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import { describe, it, expect, beforeAll, afterAll } from "vitest";

import { MockSpan, MockTracerProvider } from "../../__tests__/test-utils";
import { EVENT_GEN_AI_EVALUATION_RESULT } from "../../semconv/attributes";
import { createLangWatchSpan } from "../../span";
import { getLangWatchTracerFromProvider } from "../../tracer";
import { emitEvaluationEvent } from "../index";

const EVENT_NAME = "gen_ai.evaluation.result";

function eventOf(mockSpan: MockSpan) {
  const event = mockSpan.getEvent(EVENT_NAME);
  expect(event).toBeDefined();
  return event!;
}

describe("addEvaluation", () => {
  // A real context manager is required so `context.with(...)` propagates the
  // active span to `trace.getActiveSpan()` in the trace-level tests.
  let contextManager: ContextManager;
  beforeAll(() => {
    contextManager = new AsyncLocalStorageContextManager();
    contextManager.enable();
    context.setGlobalContextManager(contextManager);
  });
  afterAll(() => {
    contextManager.disable();
    context.disable();
  });

  it("sends OpenTelemetry's evaluation event", () => {
    expect(EVENT_GEN_AI_EVALUATION_RESULT).toBe(EVENT_NAME);
  });

  describe("when calling span.addEvaluation", () => {
    /** @scenario "The TypeScript SDK sends addEvaluation as a gen_ai.evaluation.result span event" */
    it("emits a gen_ai.evaluation.result event with the convention's and LangWatch's attributes", () => {
      const mockSpan = new MockSpan("evaluation-target");
      const span = createLangWatchSpan(mockSpan);

      const result = span.addEvaluation({
        name: "response_quality",
        type: "custom/quality",
        passed: true,
        score: 0.95,
        label: "good",
        details: "High quality response",
      });

      expect(result).toBe(span);
      expect(eventOf(mockSpan).attributes).toEqual({
        "gen_ai.evaluation.name": "response_quality",
        "gen_ai.evaluation.score.value": 0.95,
        "gen_ai.evaluation.score.label": "good",
        "gen_ai.evaluation.explanation": "High quality response",
        "langwatch.evaluation.id": expect.stringMatching(/^eval_/),
        "langwatch.evaluation.type": "custom/quality",
        "langwatch.evaluation.status": "processed",
        "langwatch.evaluation.passed": true,
      });
    });

    it("leaves every attribute the caller did not give off the event", () => {
      const mockSpan = new MockSpan("minimal-target");

      emitEvaluationEvent(mockSpan, { name: "minimal_eval" });

      expect(Object.keys(eventOf(mockSpan).attributes ?? {}).toSorted()).toEqual([
        "gen_ai.evaluation.name",
        "langwatch.evaluation.id",
        "langwatch.evaluation.status",
      ]);
    });

    it("honors an explicit evaluationId and non-default status", () => {
      const mockSpan = new MockSpan("evaluation-target-2");
      const span = createLangWatchSpan(mockSpan);

      span.addEvaluation({
        name: "toxicity",
        evaluationId: "eval_custom_123",
        status: "skipped",
        isGuardrail: true,
      });

      expect(eventOf(mockSpan).attributes).toMatchObject({
        "langwatch.evaluation.id": "eval_custom_123",
        "langwatch.evaluation.status": "skipped",
        "langwatch.evaluation.is_guardrail": true,
      });
    });

    it("aliases recordEvaluation to addEvaluation", () => {
      const mockSpan = new MockSpan("evaluation-target-3");
      const span = createLangWatchSpan(mockSpan);

      span.recordEvaluation({ name: "alias_eval", passed: false });

      expect(eventOf(mockSpan).attributes).toMatchObject({
        "gen_ai.evaluation.name": "alias_eval",
        "langwatch.evaluation.passed": false,
      });
    });

    it("sends no error attributes when error is explicitly null", () => {
      const mockSpan = new MockSpan("error-null-target");
      const span = createLangWatchSpan(mockSpan);

      span.addEvaluation({ name: "no_error_eval", error: null });

      expect(eventOf(mockSpan).attributes).not.toHaveProperty("error.type");
    });

    /** @scenario "The TypeScript SDK sends an error's class, message and stack trace" */
    it("sends an Error's class, message and stack trace", () => {
      const mockSpan = new MockSpan("error-instance-target");
      const span = createLangWatchSpan(mockSpan);

      span.addEvaluation({ name: "error_eval", status: "error", error: new TypeError("boom") });

      expect(eventOf(mockSpan).attributes).toMatchObject({
        "error.type": "TypeError",
        "exception.message": "TypeError: boom",
        "langwatch.evaluation.status": "error",
        "exception.stacktrace": expect.stringContaining("boom"),
      });
    });

    it("sends a non-Error value as an unclassified error with its text as the message", () => {
      const mockSpan = new MockSpan("error-string-target");
      const span = createLangWatchSpan(mockSpan);

      span.addEvaluation({ name: "string_error_eval", error: "plain failure" });

      expect(eventOf(mockSpan).attributes).toMatchObject({
        "error.type": "_OTHER",
        "exception.message": "plain failure",
      });
      expect(eventOf(mockSpan).attributes).not.toHaveProperty("exception.stacktrace");
    });

    it("times the event at a Date finishedAt", () => {
      const mockSpan = new MockSpan("timestamp-date-target");
      const span = createLangWatchSpan(mockSpan);

      span.addEvaluation({
        name: "timestamp_eval",
        timestamps: { startedAt: new Date(1000), finishedAt: new Date(2000) },
      });

      expect(eventOf(mockSpan).timestamp).toEqual(new Date(2000));
    });

    it("times the event at a numeric finishedAt", () => {
      const mockSpan = new MockSpan("timestamp-numeric-target");
      const span = createLangWatchSpan(mockSpan);

      span.addEvaluation({
        name: "numeric_timestamp_eval",
        timestamps: { startedAt: 5, finishedAt: 6 },
      });

      expect(eventOf(mockSpan).timestamp).toEqual(new Date(6));
    });

    it("records an early finishedAt as that instant on a real span", async () => {
      const exporter = new InMemorySpanExporter();
      const provider = new TracerProvider({
        spanProcessors: [new SimpleSpanProcessor({ exporter })],
      });
      const otelSpan = provider.getTracer("evaluation-timestamps").startSpan("evaluated");

      createLangWatchSpan(otelSpan).addEvaluation({
        name: "epoch_eval",
        timestamps: { startedAt: new Date(1000), finishedAt: new Date(2000) },
      });
      otelSpan.end();
      await provider.forceFlush();

      const [event] = exporter.getFinishedSpans()[0]!.events;
      expect(event?.time).toEqual([2, 0]);
    });

    it("preserves score of 0", () => {
      const mockSpan = new MockSpan("score-zero-target");
      const span = createLangWatchSpan(mockSpan);

      span.addEvaluation({ name: "zero_score_eval", score: 0 });

      expect(eventOf(mockSpan).attributes).toMatchObject({ "gen_ai.evaluation.score.value": 0 });
    });
  });

  describe("when calling tracer.addEvaluation (trace-level)", () => {
    it("emits the evaluation event onto the currently active span", () => {
      const mockProvider = new MockTracerProvider();
      const tracer = getLangWatchTracerFromProvider(mockProvider, "evaluation-test-tracer");

      const mockSpan = new MockSpan("root-span");

      const ctx = trace.setSpan(context.active(), mockSpan);
      context.with(ctx, () => {
        tracer.addEvaluation({
          name: "response_quality",
          passed: true,
          score: 0.95,
        });
      });

      expect(eventOf(mockSpan).attributes).toMatchObject({
        "gen_ai.evaluation.name": "response_quality",
        "gen_ai.evaluation.score.value": 0.95,
        "langwatch.evaluation.passed": true,
        "langwatch.evaluation.status": "processed",
      });
    });

    it("is a no-op when there is no active span", () => {
      const mockProvider = new MockTracerProvider();
      const tracer = getLangWatchTracerFromProvider(mockProvider, "evaluation-test-tracer-noop");

      expect(() => tracer.addEvaluation({ name: "orphan_eval", passed: true })).not.toThrow();
    });
  });
});
