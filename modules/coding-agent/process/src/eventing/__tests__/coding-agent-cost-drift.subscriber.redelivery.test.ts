import {
  LOG_FACTS_CONTRIBUTED_EVENT_TYPE,
  LOG_FACTS_CONTRIBUTED_EVENT_VERSION_LATEST,
  logFactsContributedEventSchema,
  SPAN_FACTS_CONTRIBUTED_EVENT_TYPE,
  SPAN_FACTS_CONTRIBUTED_EVENT_VERSION_LATEST,
  spanFactsContributedEventSchema,
} from "@langwatch/coding-agent-contract";
import { createRecordingMeterProvider } from "@langwatch/observability/metrics/testing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ClaudeAnswersTraceCanonicalisation } from "../../__tests__/fixtures/trace-canonicalisation.fixture.ts";
import { OtelCodingAgentCostMetricsService } from "../../services/coding-agent-cost-metrics.service.ts";
import {
  type CodingAgentCostEstimator,
  ModelCatalogCostEstimatorService,
} from "../../services/model-catalog-cost-estimator.service.ts";
import { createCodingAgentCostDriftSubscriber } from "../coding-agent-cost-drift.subscriber.ts";

describe("codingAgentCostDrift subscriber redelivery", () => {
  let metricsHarness: ReturnType<typeof createRecordingMeterProvider>;

  beforeEach(() => {
    metricsHarness = createRecordingMeterProvider();
    metricsHarness.install();
  });

  afterEach(() => {
    metricsHarness.uninstall();
  });

  it("increments the real reported-cost counter once for same-process redelivery", async () => {
    const metrics = OtelCodingAgentCostMetricsService.create();
    const subscriber = createCodingAgentCostDriftSubscriber({
      metrics,
      modelProviders: createApiFixture<CodingAgentCostEstimator>(),
      traceCanonicalisation: ClaudeAnswersTraceCanonicalisation.create(),
    });
    const event = logFactsContributedEventSchema.parse({
      id: "cost-event-1",
      aggregateId: "session-1",
      aggregateType: "coding_agent_session",
      tenantId: "project-1",
      createdAt: 1_000,
      occurredAt: 1_000,
      type: LOG_FACTS_CONTRIBUTED_EVENT_TYPE,
      version: LOG_FACTS_CONTRIBUTED_EVENT_VERSION_LATEST,
      data: {
        tenantId: "project-1",
        sessionId: "session-1",
        sessionKeySource: "provider",
        agent: "claude_cowork",
        occurredAt: 1_000,
        recordId: "record-1",
        traceId: null,
        spanId: null,
        timeUnixMs: 1_000,
        severityNumber: 9,
        providerKind: "claude_cowork",
        scopeName: "com.anthropic.claude_code.events",
        facts: { "event.name": "api_request", cost_usd: 1, model: "claude" },
      },
    });
    const context = { tenantId: "project-1", aggregateId: "session-1" };

    await subscriber.handle(event, context);
    await subscriber.handle(event, context);

    expect(
      metricsHarness.valueOf("coding_agent_cost_reported_usd_total", {
        agent: "claude_cowork",
        model: "claude",
      }),
    ).toBe(1);
  });

  describe("when the same fact is contributed again under a new event id", () => {
    const context = { tenantId: "project-1", aggregateId: "cc-session-1" };

    /** @scenario "A span contributed twice is counted once in computed cost" */
    it("records the span's computed cost once", async () => {
      const subscriber = createCodingAgentCostDriftSubscriber({
        metrics: OtelCodingAgentCostMetricsService.create(),
        modelProviders: createApiFixture<CodingAgentCostEstimator>({ estimateCost: () => 0.002 }),
        traceCanonicalisation: ClaudeAnswersTraceCanonicalisation.create(),
      });
      const contribution = (id: string) =>
        spanFactsContributedEventSchema.parse({
          ...envelope({ id, type: SPAN_FACTS_CONTRIBUTED_EVENT_TYPE }),
          idempotencyKey: "project-1:c0ffee00c0ffee00c0ffee00c0ffee00:span-1",
          version: SPAN_FACTS_CONTRIBUTED_EVENT_VERSION_LATEST,
          data: piModelCallSpan(),
        });

      await subscriber.handle(contribution("span-append-1"), context);
      await subscriber.handle(contribution("span-append-2"), context);

      expect(
        metricsHarness.valueOf("coding_agent_cost_computed_usd_total", {
          agent: "pi",
          model: "claude-opus-4-7",
        }),
      ).toBe(0.002);
    });

    /** @scenario "A log contributed twice is counted once in reported cost" */
    it("records the log record's reported cost once", async () => {
      const subscriber = createCodingAgentCostDriftSubscriber({
        metrics: OtelCodingAgentCostMetricsService.create(),
        modelProviders: createApiFixture<CodingAgentCostEstimator>(),
        traceCanonicalisation: ClaudeAnswersTraceCanonicalisation.create(),
      });
      const contribution = (id: string) =>
        logFactsContributedEventSchema.parse({
          ...envelope({ id, type: LOG_FACTS_CONTRIBUTED_EVENT_TYPE }),
          idempotencyKey: "project-1:record-1",
          version: LOG_FACTS_CONTRIBUTED_EVENT_VERSION_LATEST,
          data: apiRequestLog(),
        });

      await subscriber.handle(contribution("log-append-1"), context);
      await subscriber.handle(contribution("log-append-2"), context);

      expect(
        metricsHarness.valueOf("coding_agent_cost_reported_usd_total", {
          agent: "claude_code",
          model: "claude-opus-4-8",
        }),
      ).toBe(0.03);
    });

    it("gives every append of one fact the same short hashed queue dedup id", () => {
      const dedup = createCodingAgentCostDriftSubscriber({
        metrics: OtelCodingAgentCostMetricsService.create(),
        modelProviders: createApiFixture<CodingAgentCostEstimator>(),
        traceCanonicalisation: ClaudeAnswersTraceCanonicalisation.create(),
      }).options?.deduplication;
      if (dedup === undefined || dedup === "aggregate") {
        throw new Error("expected a dedup config");
      }
      const append = (id: string) =>
        logFactsContributedEventSchema.parse({
          ...envelope({ id, type: LOG_FACTS_CONTRIBUTED_EVENT_TYPE }),
          idempotencyKey: "project-1:record-1",
          version: LOG_FACTS_CONTRIBUTED_EVENT_VERSION_LATEST,
          data: apiRequestLog(),
        });

      expect(dedup.makeId(append("log-append-2"))).toBe(dedup.makeId(append("log-append-1")));
      expect(dedup.makeId(append("log-append-1"))).toMatch(/^[0-9a-f]{32}$/);
      expect(dedup.shouldSurviveDispatch).toBe(true);
    });
  });

  describe("given the subscriber's enqueue filter", () => {
    const filter = createCodingAgentCostDriftSubscriber({
      metrics: OtelCodingAgentCostMetricsService.create(),
      modelProviders: createApiFixture<CodingAgentCostEstimator>(),
      traceCanonicalisation: ClaudeAnswersTraceCanonicalisation.create(),
    }).options?.enqueue?.filter;
    const span = (data: Record<string, unknown>) =>
      spanFactsContributedEventSchema.parse({
        ...envelope({ id: "span-append-1", type: SPAN_FACTS_CONTRIBUTED_EVENT_TYPE }),
        version: SPAN_FACTS_CONTRIBUTED_EVENT_VERSION_LATEST,
        data: { ...piModelCallSpan(), ...data },
      });
    const log = (facts: Record<string, string | number>) =>
      logFactsContributedEventSchema.parse({
        ...envelope({ id: "log-append-1", type: LOG_FACTS_CONTRIBUTED_EVENT_TYPE }),
        version: LOG_FACTS_CONTRIBUTED_EVENT_VERSION_LATEST,
        data: { ...apiRequestLog(), facts },
      });

    /** @scenario "A record with no cost queues no cost job" */
    it("queues no job for a span that is not a model call or a log that carries no cost", () => {
      expect(
        [
          span({ name: "claude_code.tool", agent: "claude_code" }),
          log({ "event.name": "claude_code.tool_result", model: "claude-opus-4-8" }),
          log({ "event.name": "claude_code.api_request", cost_usd: 0, model: "claude-opus-4-8" }),
        ].map((event) => filter?.(event)),
      ).toEqual([false, false, false]);
    });

    it("queues a job for a model-call span and a costed api_request log", () => {
      expect(
        [
          span({}),
          span({ name: "claude_code.llm_request", agent: "claude_code", facts: {} }),
          log({ "event.name": "claude_code.api_request", cost_usd: 0.03, model: "claude" }),
        ].map((event) => filter?.(event)),
      ).toEqual([true, true, true]);
    });
  });

  describe("when a pi model-call span reports a cost the catalogue disagrees with", () => {
    /** @scenario "The two figures disagreeing is readable, not reconciled away" */
    it("records the computed and the reported figure each on its own counter", async () => {
      const subscriber = createCodingAgentCostDriftSubscriber({
        metrics: OtelCodingAgentCostMetricsService.create(),
        modelProviders: createApiFixture<CodingAgentCostEstimator>({ estimateCost: () => 0.002 }),
        traceCanonicalisation: ClaudeAnswersTraceCanonicalisation.create(),
      });
      const event = spanFactsContributedEventSchema.parse({
        id: "pi-call-1",
        aggregateId: "pi-session-1",
        aggregateType: "coding_agent_session",
        tenantId: "project-1",
        createdAt: 1_000,
        occurredAt: 1_000,
        type: SPAN_FACTS_CONTRIBUTED_EVENT_TYPE,
        version: SPAN_FACTS_CONTRIBUTED_EVENT_VERSION_LATEST,
        data: {
          tenantId: "project-1",
          sessionId: "pi-session-1",
          sessionKeySource: "provider",
          agent: "pi",
          occurredAt: 1_000,
          traceId: "c0ffee00c0ffee00c0ffee00c0ffee00",
          spanId: "span-1",
          name: "pi.ai.request",
          startTimeUnixMs: 1_000,
          endTimeUnixMs: 2_500,
          statusCode: 0,
          scopeName: null,
          facts: {
            "pi.session.id": "pi-session-1",
            "gen_ai.request.model": "claude-opus-4-7",
            "gen_ai.usage.input_tokens": 120,
            "gen_ai.usage.output_tokens": 30,
            "pi.ai.usage.cost": 0.0875,
          },
        },
      });

      await subscriber.handle(event, { tenantId: "project-1", aggregateId: "pi-session-1" });

      const labels = { agent: "pi", model: "claude-opus-4-7" };
      expect(metricsHarness.valueOf("coding_agent_cost_computed_usd_total", labels)).toBe(0.002);
      expect(metricsHarness.valueOf("coding_agent_cost_reported_usd_total", labels)).toBe(0.0875);
    });
  });

  describe("when a Claude Code call's span names the 1M-context request id and its log the served model", () => {
    /** @scenario "A model call's computed and reported figures share one model label" */
    it("records both figures under the served model's label", async () => {
      const subscriber = createCodingAgentCostDriftSubscriber({
        metrics: OtelCodingAgentCostMetricsService.create(),
        modelProviders: ModelCatalogCostEstimatorService.create(),
        traceCanonicalisation: ClaudeAnswersTraceCanonicalisation.create(),
      });
      const context = { tenantId: "project-1", aggregateId: "cc-session-1" };
      const shared = {
        tenantId: "project-1",
        sessionId: "cc-session-1",
        sessionKeySource: "provider",
        agent: "claude_code",
        occurredAt: 1_000,
      };
      const span = spanFactsContributedEventSchema.parse({
        ...envelope({ id: "cc-span-1", type: SPAN_FACTS_CONTRIBUTED_EVENT_TYPE }),
        version: SPAN_FACTS_CONTRIBUTED_EVENT_VERSION_LATEST,
        data: {
          ...shared,
          traceId: "c0ffee00c0ffee00c0ffee00c0ffee00",
          spanId: "span-1",
          name: "claude_code.llm_request",
          startTimeUnixMs: 1_000,
          endTimeUnixMs: 2_500,
          statusCode: 0,
          scopeName: null,
          facts: { model: "claude-opus-4-8[1m]", input_tokens: 500, output_tokens: 800 },
        },
      });
      const log = logFactsContributedEventSchema.parse({
        ...envelope({ id: "cc-log-1", type: LOG_FACTS_CONTRIBUTED_EVENT_TYPE }),
        version: LOG_FACTS_CONTRIBUTED_EVENT_VERSION_LATEST,
        data: {
          ...shared,
          recordId: "record-1",
          traceId: null,
          spanId: null,
          timeUnixMs: 2_500,
          severityNumber: 9,
          providerKind: "claude_code",
          scopeName: "com.anthropic.claude_code.events",
          facts: { "event.name": "api_request", cost_usd: 0.03, model: "claude-opus-4-8" },
        },
      });

      await subscriber.handle(span, context);
      await subscriber.handle(log, context);

      const labels = { agent: "claude_code", model: "claude-opus-4-8" };
      // Opus 4.8 at $5/$25 per MTok: 500 in and 800 out cost $0.0225.
      expect(metricsHarness.valueOf("coding_agent_cost_computed_usd_total", labels)).toBeCloseTo(
        0.0225,
        8,
      );
      expect(metricsHarness.valueOf("coding_agent_cost_reported_usd_total", labels)).toBe(0.03);
    });
  });
});

/** A pi model call's span: the catalogue prices it and pi reports its own cost beside. */
function piModelCallSpan() {
  return {
    tenantId: "project-1",
    sessionId: "cc-session-1",
    sessionKeySource: "provider",
    agent: "pi",
    occurredAt: 1_000,
    traceId: "c0ffee00c0ffee00c0ffee00c0ffee00",
    spanId: "span-1",
    name: "pi.ai.request",
    startTimeUnixMs: 1_000,
    endTimeUnixMs: 2_500,
    statusCode: 0,
    scopeName: null,
    facts: {
      "pi.session.id": "cc-session-1",
      "gen_ai.request.model": "claude-opus-4-7",
      "gen_ai.usage.input_tokens": 120,
      "gen_ai.usage.output_tokens": 30,
      "pi.ai.usage.cost": 0.0875,
    },
  };
}

/** A Claude Code api_request log record stating what the call was billed. */
function apiRequestLog() {
  return {
    tenantId: "project-1",
    sessionId: "cc-session-1",
    sessionKeySource: "provider",
    agent: "claude_code",
    occurredAt: 1_000,
    recordId: "record-1",
    traceId: null,
    spanId: null,
    timeUnixMs: 2_500,
    severityNumber: 9,
    providerKind: "claude_code",
    scopeName: "com.anthropic.claude_code.events",
    facts: { "event.name": "api_request", cost_usd: 0.03, model: "claude-opus-4-8" },
  };
}

function envelope({ id, type }: { id: string; type: string }) {
  return {
    id,
    aggregateId: "cc-session-1",
    aggregateType: "coding_agent_session",
    tenantId: "project-1",
    createdAt: 1_000,
    occurredAt: 1_000,
    type,
  };
}
