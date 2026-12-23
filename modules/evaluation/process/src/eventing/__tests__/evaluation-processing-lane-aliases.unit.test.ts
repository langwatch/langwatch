/**
 * Main's trace reactors' queued jobs run on evaluation's lanes for one release.
 * Spec: modules/evaluation/specs/trace-evaluation-trigger.feature
 */
import type { EvaluationRunData } from "@langwatch/evaluation-contract";
import type {
  AppendStore,
  EventSubscriberDefinition,
  FoldProjectionStore,
} from "@langwatch/eventing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { ORIGIN_RESOLVED_EVENT_TYPE, SPAN_RECEIVED_EVENT_TYPE } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { ErasedTraces } from "../../__tests__/support/erased-traces.fixture.ts";
import type { EvaluationExecutionIntentService } from "../../features/execution/services/evaluation-execution-intent.service.ts";
import { EvaluationErasedTraceService } from "../../services/evaluation-erased-trace.service.ts";
import type { EvaluationAnalyticsRollupRow } from "../evaluation-analytics-rollup.projection.ts";
import type { EvaluationAnalyticsData } from "../evaluation-analytics-row.projection.ts";
import { ExecuteEvaluationCommand } from "../evaluation-execution.intent.ts";
import {
  createEvaluationProcessingPipeline,
  type EvaluationPeerReactions,
} from "../evaluation-processing-definition.pipeline.ts";

function build({ peerReactions }: { peerReactions?: EvaluationPeerReactions }) {
  return createEvaluationProcessingPipeline({
    evalRunStore: createApiFixture<FoldProjectionStore<EvaluationRunData>>({}),
    evaluationAnalyticsStore: createApiFixture<FoldProjectionStore<EvaluationAnalyticsData>>({}),
    evaluationAnalyticsRollupAppendStore: createApiFixture<
      AppendStore<EvaluationAnalyticsRollupRow>
    >({}),
    executeEvaluationCommand: ExecuteEvaluationCommand.create(
      createApiFixture<Pick<EvaluationExecutionIntentService, "execute">>({}),
    ),
    erasedTraces: EvaluationErasedTraceService.create({ traces: new ErasedTraces().api }),
    peerReactions,
  });
}

const peerReactions: EvaluationPeerReactions = {
  evaluationTrigger: vi.fn(async () => undefined),
  customEvaluationSync: vi.fn(async () => undefined),
  collectorEvaluation: vi.fn(async () => undefined),
  logEvaluationResult: vi.fn(async () => undefined),
};

describe("evaluation_processing's aliases of main's trace reactor lanes", () => {
  describe("when evaluation registers its reactions to trace's span facts", () => {
    /** @scenario "Trigger jobs the previous release queued on trace run on evaluation's lanes" */
    it("splits main's trigger lane by event type across its two trigger lanes", () => {
      const { laneAliases } = build({ peerReactions });

      expect(
        laneAliases?.filter(({ from }) => from === "trace_processing:reactor:evaluationTrigger"),
      ).toEqual([
        {
          from: "trace_processing:reactor:evaluationTrigger",
          to: { jobType: "subscriber", lane: "traceEvaluationTrigger" },
          eventTypes: [SPAN_RECEIVED_EVENT_TYPE],
        },
        {
          from: "trace_processing:reactor:evaluationTrigger",
          to: { jobType: "subscriber", lane: "traceOriginEvaluationTrigger" },
          eventTypes: [ORIGIN_RESOLVED_EVENT_TYPE],
        },
      ]);
    });

    /** @scenario "SDK-evaluation jobs the previous release queued on trace run on evaluation's lane" */
    it("aliases main's SDK-evaluation lane to its own", () => {
      const { laneAliases } = build({ peerReactions });

      expect(
        laneAliases?.filter(({ from }) => from === "trace_processing:reactor:customEvaluationSync"),
      ).toEqual([
        {
          from: "trace_processing:reactor:customEvaluationSync",
          to: { jobType: "subscriber", lane: "traceCustomEvaluationSync" },
          eventTypes: [SPAN_RECEIVED_EVENT_TYPE],
        },
      ]);
    });
  });

  describe("when no trace pipeline runs in the process", () => {
    /** @scenario "A process with no trace reactions declares no alias of trace's lanes" */
    it("declares no alias of a trace lane", () => {
      const aliases = build({}).laneAliases ?? [];

      expect(aliases.filter(({ from }) => from.startsWith("trace_processing:"))).toEqual([]);
    });
  });
});

describe("evaluation's trace triggers on a spent job", () => {
  function lanes() {
    const registered = new Map<string, EventSubscriberDefinition>();
    for (const projection of build({ peerReactions }).globalProjections ?? []) {
      projection.register(
        createApiFixture<Parameters<typeof projection.register>[0]>({
          registerEventSubscriber: (subscriber) => void registered.set(subscriber.name, subscriber),
        }),
      );
    }
    return registered;
  }

  describe("when the span trigger registers", () => {
    /** @scenario "Each order-free trace subscriber declares that a spent job is dead-lettered" */
    it("dead-letters a spent job instead of blocking the trace", () => {
      expect(
        lanes().get("evaluation_processing.traceEvaluationTrigger")?.options?.onExhausted,
      ).toBe("dead-letter");
    });
  });

  describe("when the origin trigger, built from the same settle window, registers", () => {
    /**
     * @scenario "Opting one lane in leaves the lanes built from the same settle helper as they were"
     */
    it("declares no outcome, so a spent job still blocks", () => {
      const origin = lanes().get("evaluation_processing.traceOriginEvaluationTrigger");

      expect(origin).toBeDefined();
      expect(origin?.options?.onExhausted).toBeUndefined();
    });
  });
});
