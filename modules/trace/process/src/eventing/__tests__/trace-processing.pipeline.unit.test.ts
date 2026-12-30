/**
 * @vitest-environment node
 * Trace's order-free subscribers dead-letter a spent job instead of blocking the trace.
 * Spec: specs/trace-processing/spent-trace-subscriber-jobs.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { TraceCanonicalisationService } from "../../features/derivation/services/trace-canonicalisation.service.ts";
import { DEFERRED_ORIGIN_SUBSCRIBER_NAME } from "../deferred-origin.subscriber.ts";
import type { EventingRecordSpanAdapter } from "../record-span.commands.ts";
import {
  EventingTracePipelineAdapter,
  type EventingTracePipelineAdapterOptions,
} from "../trace-processing-projections.pipeline.ts";
import { buildTraceProcessingConsumer } from "../trace-processing.pipeline.ts";

type Options = EventingTracePipelineAdapterOptions;
type Reactions = Parameters<typeof buildTraceProcessingConsumer>[1];

/** The consuming pipeline as the worker builds it; no reaction runs in these tests. */
function consumer() {
  const projections = EventingTracePipelineAdapter.create({
    spanStore: createApiFixture<Options["spanStore"]>(),
    summaryStore: createApiFixture<Options["summaryStore"]>(),
    derivedStore: createApiFixture<Options["derivedStore"]>(),
    rollupStore: createApiFixture<Options["rollupStore"]>(),
    spanAnalyticsStore: createApiFixture<Options["spanAnalyticsStore"]>(),
    canonicalisation: TraceCanonicalisationService.create(),
    ioExtraction: createApiFixture<Options["ioExtraction"]>(),
    mediaReferences: createApiFixture<Options["mediaReferences"]>(),
    modelCosts: createApiFixture<Options["modelCosts"]>(),
    spanNormalization: createApiFixture<Options["spanNormalization"]>(),
    prepareEventForProjection: (event) => event,
    recordSpanCommand: createApiFixture<EventingRecordSpanAdapter>(),
  }).build();
  return buildTraceProcessingConsumer(
    projections,
    createApiFixture<Reactions>({ broadcastDisabled: false, writeCompactOriginJobs: false }),
  );
}

describe("trace's subscribers on a spent job", () => {
  describe("when the pipeline registers the deferred origin check and the trace-failed fact", () => {
    /** @scenario "Each order-free trace subscriber declares that a spent job is dead-lettered" */
    it("dead-letters a spent job of either instead of blocking the trace", () => {
      const subscribers = consumer().foldSubscribers;

      for (const name of [DEFERRED_ORIGIN_SUBSCRIBER_NAME, "traceFailed"]) {
        expect(subscribers.get(name)?.definition.options?.onExhausted, name).toBe("dead-letter");
      }
    });
  });
});
