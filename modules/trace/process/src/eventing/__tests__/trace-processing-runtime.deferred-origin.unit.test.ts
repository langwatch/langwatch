/**
 * @vitest-environment node
 * Spec: specs/traces/explicit-application-origin.feature
 * Spec: specs/trace-processing/backfilled-trace-read-anchor.feature
 * Spec: specs/trace-processing/blank-trace-id-consumers.feature
 */
import type * as Observability from "@langwatch/observability";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import {
  BLANK_TRACE_ID_SKIPPED,
  traceSummaryLookupInputSchema,
  type TraceSummaryData,
} from "@langwatch/trace-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ownProofAuthorizer } from "../../__tests__/support/authorization-proofs.fixture.ts";
import { TraceCanonicalisationService } from "../../features/derivation/services/trace-canonicalisation.service.ts";
import { MemoryTraceRepositories } from "../../repositories/memory/memory.trace.repositories.ts";
import { DEFERRED_ORIGIN_SUBSCRIBER_NAME } from "../deferred-origin.subscriber.ts";
import {
  type TraceProcessingPipelineInput,
  TraceProcessingRuntimeAdapter,
} from "../trace-processing-runtime.pipeline.ts";
import { createInitState, createSpanReceivedEvent } from "./trace-summary-test.fixtures.ts";

const logged = await vi.hoisted(async () => {
  const { createTestLogger } = await import("@langwatch/test-harness");
  return createTestLogger();
});

vi.mock("@langwatch/observability", async (importActual) => {
  const actual = await importActual<typeof Observability>();
  return { ...actual, createLogger: () => logged.logger };
});

type Input = TraceProcessingPipelineInput;
const TRACE_ID = "aaaa0000000000000000000000000001";

function summaryWith(origin?: string): TraceSummaryData {
  const state = createInitState();
  return { ...state, attributes: origin ? { "langwatch.origin": origin } : {} };
}

function compose({ storedSummary }: { storedSummary: TraceSummaryData | null }) {
  const resolveOrigin = vi.fn<Input["commands"]["resolveOrigin"]>(async () => undefined);
  // Parses its input as TraceService.findSummary does, so a refused id throws here too.
  const findSummary = vi.fn<Input["findSummary"]>(async (input) => {
    traceSummaryLookupInputSchema.parse(input);
    return storedSummary;
  });
  const pipeline = TraceProcessingRuntimeAdapter.create({
    role: "worker",
    authorizeFoldRead: ownProofAuthorizer,
    tokenizer: createApiFixture<Input["tokenizer"]>(),
    peers: createApiFixture<Input["peers"]>(),
    repositories: MemoryTraceRepositories.create(),
    canonicalisation: TraceCanonicalisationService.create(),
    spool: createApiFixture<Input["spool"]>(),
    commands: createApiFixture<Input["commands"]>({ resolveOrigin }),
    findSummary,
    recordTrackedEvent: async () => undefined,
    broadcast: createApiFixture<Input["broadcast"]>(),
    milestones: createApiFixture<Input["milestones"]>(),
  }).build({ participation: "consume" });
  const subscriber = pipeline.foldSubscribers.get(DEFERRED_ORIGIN_SUBSCRIBER_NAME);
  if (!subscriber)
    throw new Error("the pipeline registered no deferredOriginResolution subscriber");
  return { subscriber, resolveOrigin, findSummary };
}

/** The job fires with the fold captured when the first span armed it: no origin yet. */
const SPAN_OCCURRED_AT = Date.now();

async function fireArmedJob(subscriber: ReturnType<typeof compose>["subscriber"]) {
  await subscriber.definition.handle(createSpanReceivedEvent({ occurredAt: SPAN_OCCURRED_AT }), {
    tenantId: "tenant-1",
    aggregateId: TRACE_ID,
    foldState: summaryWith(),
  });
}

describe("the composed deferredOriginResolution subscriber", () => {
  describe("when the armed job fires and the stored summary still has no origin", () => {
    /** @scenario 'Deferred check treats still-empty origin as "application"' */
    it("re-reads the summary and resolves the trace as application", async () => {
      const { subscriber, resolveOrigin, findSummary } = compose({ storedSummary: summaryWith() });

      await fireArmedJob(subscriber);

      expect(findSummary).toHaveBeenCalledWith({
        projectId: "tenant-1",
        traceId: TRACE_ID,
        occurredAtMs: SPAN_OCCURRED_AT,
      });
      expect(resolveOrigin).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: "tenant-1",
          traceId: TRACE_ID,
          origin: "application",
          reason: "deferred_fallback",
        }),
      );
    });
  });

  describe("when the stored summary of a backfilled trace has no origin", () => {
    /** @scenario "The deferred origin is stamped with the trace's storage anchor" */
    it("stamps the origin event with the trace's storage anchor, not the time it ran", async () => {
      const storageAnchorMs = SPAN_OCCURRED_AT - 9 * 24 * 60 * 60 * 1000;
      const { subscriber, resolveOrigin } = compose({
        storedSummary: { ...summaryWith(), storageAnchorMs },
      });

      await fireArmedJob(subscriber);

      expect(resolveOrigin).toHaveBeenCalledWith(
        expect.objectContaining({ origin: "application", occurredAt: storageAnchorMs }),
      );
    });
  });

  describe("when a later span named an origin before the job fired", () => {
    it("dispatches nothing, because the fresh summary is already resolved", async () => {
      const { subscriber, resolveOrigin } = compose({ storedSummary: summaryWith("evaluation") });

      await fireArmedJob(subscriber);

      expect(resolveOrigin).not.toHaveBeenCalled();
    });
  });

  describe("when the armed job's trace id addresses no trace", () => {
    beforeEach(() => {
      logged.lines.length = 0;
    });

    /** @scenario "The deferred origin check skips a trace whose id addresses no trace" */
    it.each([
      ["an empty id", ""],
      ["an id of NUL bytes", "\u0000\u0000\u0000\u0000"],
    ])("reads no summary, resolves nothing and completes for %s", async (_, traceId) => {
      const { subscriber, resolveOrigin, findSummary } = compose({ storedSummary: summaryWith() });

      await subscriber.definition.handle(
        createSpanReceivedEvent({ occurredAt: SPAN_OCCURRED_AT }),
        { tenantId: "tenant-1", aggregateId: traceId, foldState: summaryWith() },
      );

      expect(findSummary).not.toHaveBeenCalled();
      expect(resolveOrigin).not.toHaveBeenCalled();
      expect(logged.lines.filter((line) => line.msg === BLANK_TRACE_ID_SKIPPED)).toEqual([
        expect.objectContaining({
          level: 40,
          consumer: "trace_processing.deferredOriginResolution",
          tenantId: "tenant-1",
          traceIdLength: traceId.length,
        }),
      ]);
    });
  });
});
