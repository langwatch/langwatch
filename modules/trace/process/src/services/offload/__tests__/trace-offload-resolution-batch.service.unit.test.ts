import { describe, expect, it, vi } from "vitest";

import { TraceCanonicalisationService } from "#features/derivation/services/trace-canonicalisation.service";

/**
 * @see #4991, #4888
 * Bulk batch resolver: bounded-concurrency pass over event_log for exports,
 * threads, and annotations. Degrades per-ref without failing the batch.
 */
import { OFFLOAD_RECALL_CONCURRENCY } from "../../../repositories/trace-payload-reader.repository.ts";
import { TraceOffloadResolutionBatchService } from "../../trace-offload-resolution-batch.service.ts";

// TraceIOExtractionService wraps its methods in getLangWatchTracer spans.
vi.mock("langwatch", () => ({
  getLangWatchTracer: () => ({
    withActiveSpan: (
      _name: string,
      _opts: unknown,
      fn: (span: { setAttributes: () => void }) => unknown,
    ) => fn({ setAttributes: () => undefined }),
  }),
}));

import {
  EVENTREF_ATTR_PREFIX,
  type NormalizedSpan,
  NormalizedSpanKind,
  NormalizedStatusCode,
} from "@langwatch/trace-contract";

import { TraceIOExtractionService } from "../../../features/derivation/services/trace-io-extraction.service.ts";
import {
  type TraceBlobStoreService,
  BlobNotFoundError,
} from "../../../features/media/services/trace-blob-store.service.ts";
import {
  blobStoreReading,
  eventLogReads,
} from "../../__tests__/support/trace-blob-store.support.ts";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeSpan(
  overrides: Partial<NormalizedSpan> & {
    spanAttributes?: Record<string, unknown>;
  } = {},
): NormalizedSpan {
  return {
    id: "span-1",
    traceId: "trace-1",
    spanId: "span-1",
    tenantId: "proj-1",
    parentSpanId: null,
    parentTraceId: null,
    parentIsRemote: null,
    sampled: true,
    startTimeUnixMs: 0,
    endTimeUnixMs: 1000,
    durationMs: 1000,
    name: "test-span",
    kind: NormalizedSpanKind.INTERNAL,
    resourceAttributes: {},
    spanAttributes: {},
    events: [],
    links: [],
    statusMessage: null,
    statusCode: NormalizedStatusCode.OK,
    instrumentationScope: { name: "test", version: null },
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
    // Required (nullable) since #5012 wired per-span cost into NormalizedSpan.
    // Blob resolution is cost-agnostic, so null is the honest fixture value.
    cost: null,
    nonBilledCost: null,
    ...overrides,
  };
}

/** A span carrying an output eventref pointer (preview + reserved ref key). */
function makeSpanWithOutputRef({
  traceId,
  spanId,
  eventId,
  preview = "preview…",
}: {
  traceId: string;
  spanId: string;
  eventId: string;
  preview?: string;
}): NormalizedSpan {
  return makeSpan({
    traceId,
    spanId,
    spanAttributes: {
      "langwatch.output": preview,
      [`${EVENTREF_ATTR_PREFIX}langwatch.output`]: JSON.stringify({
        field: "langwatch.output",
        eventId,
      }),
    },
  });
}

function createMockLogger() {
  return {
    warn: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  };
}

/**
 * A TraceBlobStoreService whose event_log read tracks in-flight concurrency so the test can
 * assert the resolver never exceeds the pool size. Each call resolves after a
 * microtask delay so overlapping calls are observable.
 */
function makeConcurrencyTrackingBlobStore(fullValue: string): {
  blobStore: TraceBlobStoreService;
  getCalls: () => number;
  peakConcurrency: () => number;
} {
  let inFlight = 0;
  let peak = 0;
  let calls = 0;
  const blobStore = blobStoreReading(async () => {
    calls++;
    inFlight++;
    peak = Math.max(peak, inFlight);
    // Yield several microtasks so concurrent calls actually overlap.
    await new Promise((r) => setTimeout(r, 1));
    inFlight--;
    return fullValue;
  });
  return {
    blobStore,
    getCalls: () => calls,
    peakConcurrency: () => peak,
  };
}

const realIOService = TraceIOExtractionService.create(TraceCanonicalisationService.create());

// ---------------------------------------------------------------------------
// AC6 — streamed / bounded-concurrency resolution
// ---------------------------------------------------------------------------

describe("TraceOffloadResolutionBatchService.create().resolveOffloadedTracesBatch() — AC6 bounded resolution", () => {
  describe("given a large result set where every trace has one offloaded span", () => {
    const TRACE_COUNT = OFFLOAD_RECALL_CONCURRENCY * 3;
    const fullValue = "X".repeat(100_000);

    function buildResultSet(): NormalizedSpan[][] {
      return Array.from({ length: TRACE_COUNT }, (_v, i) => [
        makeSpanWithOutputRef({
          traceId: `trace-${i}`,
          spanId: `span-${i}`,
          eventId: `evt-${i}`,
        }),
      ]);
    }

    describe("when resolved as a batch", () => {
      it("never exceeds the configured event_log read concurrency", async () => {
        const { blobStore, peakConcurrency } = makeConcurrencyTrackingBlobStore(fullValue);

        await TraceOffloadResolutionBatchService.create().resolveOffloadedTracesBatch({
          projectId: "proj-1",
          spansPerTrace: buildResultSet(),
          blobStore,
          ioExtractionService: realIOService,
          logger: createMockLogger(),
        });

        expect(peakConcurrency()).toBeGreaterThan(0);
        expect(peakConcurrency()).toBeLessThanOrEqual(OFFLOAD_RECALL_CONCURRENCY);
      });

      it("issues exactly one event_log read per trace event (no N×M blow-up)", async () => {
        const { blobStore, getCalls } = makeConcurrencyTrackingBlobStore(fullValue);

        await TraceOffloadResolutionBatchService.create().resolveOffloadedTracesBatch({
          projectId: "proj-1",
          spansPerTrace: buildResultSet(),
          blobStore,
          ioExtractionService: realIOService,
          logger: createMockLogger(),
        });

        expect(getCalls()).toBe(TRACE_COUNT);
      });

      it("reads every field of one trace event with a single event read", async () => {
        const blobStore = blobStoreReading(async ({ field }) => `full ${field}`);
        const span = makeSpan({
          traceId: "trace-two-fields",
          spanAttributes: {
            "langwatch.input": "input preview",
            "langwatch.output": "output preview",
            [`${EVENTREF_ATTR_PREFIX}langwatch.input`]: JSON.stringify({
              field: "langwatch.input",
              eventId: "evt-shared",
            }),
            [`${EVENTREF_ATTR_PREFIX}langwatch.output`]: JSON.stringify({
              field: "langwatch.output",
              eventId: "evt-shared",
            }),
          },
        });

        const results =
          await TraceOffloadResolutionBatchService.create().resolveOffloadedTracesBatch({
            projectId: "proj-1",
            spansPerTrace: [[span]],
            blobStore,
            ioExtractionService: realIOService,
            logger: createMockLogger(),
          });

        expect(eventLogReads(blobStore)).toHaveBeenCalledTimes(1);
        expect(eventLogReads(blobStore).mock.calls[0]![0]).toMatchObject({
          tenantId: "proj-1",
          traceId: "trace-two-fields",
          eventId: "evt-shared",
          fields: expect.arrayContaining(["langwatch.input", "langwatch.output"]),
        });
        expect(results[0]!.resolvedSpans[0]!.spanAttributes).toMatchObject({
          "langwatch.input": "full langwatch.input",
          "langwatch.output": "full langwatch.output",
        });
      });

      it("returns one resolution entry per input trace, in order, all resolved", async () => {
        const { blobStore } = makeConcurrencyTrackingBlobStore(fullValue);

        const results =
          await TraceOffloadResolutionBatchService.create().resolveOffloadedTracesBatch({
            projectId: "proj-1",
            spansPerTrace: buildResultSet(),
            blobStore,
            ioExtractionService: realIOService,
            logger: createMockLogger(),
          });

        expect(results).toHaveLength(TRACE_COUNT);
        expect(results.every((r) => r.anyResolved)).toBe(true);
        expect(results[0]!.resolvedSpans[0]!.spanAttributes["langwatch.output"]).toBe(fullValue);
      });
    });
  });

  describe("given the same trace referenced twice in one result set", () => {
    const fullValue = "shared-full-value";

    describe("when resolved as a batch", () => {
      it("dedupes identical (eventId, field) refs into a single event_log read", async () => {
        const { blobStore, getCalls } = makeConcurrencyTrackingBlobStore(fullValue);
        const span = makeSpanWithOutputRef({
          traceId: "trace-dup",
          spanId: "span-dup",
          eventId: "evt-dup",
        });

        const results =
          await TraceOffloadResolutionBatchService.create().resolveOffloadedTracesBatch({
            projectId: "proj-1",
            spansPerTrace: [[span], [span]],
            blobStore,
            ioExtractionService: realIOService,
            logger: createMockLogger(),
          });

        expect(getCalls()).toBe(1);
        // Both output traces still receive the full value.
        expect(results[0]!.resolvedSpans[0]!.spanAttributes["langwatch.output"]).toBe(fullValue);
        expect(results[1]!.resolvedSpans[0]!.spanAttributes["langwatch.output"]).toBe(fullValue);
      });
    });
  });

  describe("given an eventref already decoded by attribute deserialization", () => {
    describe("when resolved as a batch", () => {
      it("restores the full value and removes the reserved attribute", async () => {
        const { blobStore } = makeConcurrencyTrackingBlobStore("full batch output");
        const span = makeSpan({
          spanAttributes: {
            "langwatch.output": "preview",
            [`${EVENTREF_ATTR_PREFIX}langwatch.output`]: {
              field: "langwatch.output",
              eventId: "evt-decoded",
            },
          },
        });

        const results =
          await TraceOffloadResolutionBatchService.create().resolveOffloadedTracesBatch({
            projectId: "proj-1",
            spansPerTrace: [[span]],
            blobStore,
            ioExtractionService: realIOService,
            logger: createMockLogger(),
          });

        expect(results[0]!.resolvedSpans[0]!.spanAttributes).toMatchObject({
          "langwatch.output": "full batch output",
        });
        expect(
          results[0]!.resolvedSpans[0]!.spanAttributes[`${EVENTREF_ATTR_PREFIX}langwatch.output`],
        ).toBeUndefined();
      });
    });
  });

  describe("given a trace with no offloaded spans", () => {
    describe("when resolved as a batch", () => {
      it("issues zero event_log reads and returns the spans untouched", async () => {
        const { blobStore, getCalls } = makeConcurrencyTrackingBlobStore("unused");
        const plainSpan = makeSpan({
          traceId: "trace-plain",
          spanAttributes: { "langwatch.output": "small inline value" },
        });

        const results =
          await TraceOffloadResolutionBatchService.create().resolveOffloadedTracesBatch({
            projectId: "proj-1",
            spansPerTrace: [[plainSpan]],
            blobStore,
            ioExtractionService: realIOService,
            logger: createMockLogger(),
          });

        expect(getCalls()).toBe(0);
        expect(results[0]!.anyResolved).toBe(false);
        expect(results[0]!.resolvedSpans[0]!.spanAttributes["langwatch.output"]).toBe(
          "small inline value",
        );
      });
    });
  });
});

// ---------------------------------------------------------------------------
// AC7 — degrade to preview WITH a warn log
// ---------------------------------------------------------------------------

describe("TraceOffloadResolutionBatchService.create().resolveOffloadedTracesBatch() — AC7 graceful degradation", () => {
  describe("given one trace whose event_log row is missing", () => {
    function makeMissingRowBlobStore(): TraceBlobStoreService {
      return blobStoreReading(async ({ field }: { field: string }) => {
        throw new BlobNotFoundError("evt-missing", field, "proj-1");
      });
    }

    describe("when resolved as a batch", () => {
      it("keeps the preview value for the unresolved field", async () => {
        const logger = createMockLogger();
        const results =
          await TraceOffloadResolutionBatchService.create().resolveOffloadedTracesBatch({
            projectId: "proj-1",
            spansPerTrace: [
              [
                makeSpanWithOutputRef({
                  traceId: "trace-x",
                  spanId: "span-x",
                  eventId: "evt-missing",
                  preview: "the 64KB preview",
                }),
              ],
            ],
            blobStore: makeMissingRowBlobStore(),
            ioExtractionService: realIOService,
            logger,
          });

        expect(results[0]!.resolvedSpans[0]!.spanAttributes["langwatch.output"]).toBe(
          "the 64KB preview",
        );
        expect(results[0]!.anyResolved).toBe(false);
      });

      it("logs a warning (no silent truncation)", async () => {
        const logger = createMockLogger();
        await TraceOffloadResolutionBatchService.create().resolveOffloadedTracesBatch({
          projectId: "proj-1",
          spansPerTrace: [
            [
              makeSpanWithOutputRef({
                traceId: "trace-x",
                spanId: "span-x",
                eventId: "evt-missing",
              }),
            ],
          ],
          blobStore: makeMissingRowBlobStore(),
          ioExtractionService: realIOService,
          logger,
        });

        expect(logger.warn).toHaveBeenCalled();
      });

      it("strips the reserved eventref key even when resolution fails", async () => {
        const logger = createMockLogger();
        const results =
          await TraceOffloadResolutionBatchService.create().resolveOffloadedTracesBatch({
            projectId: "proj-1",
            spansPerTrace: [
              [
                makeSpanWithOutputRef({
                  traceId: "trace-x",
                  spanId: "span-x",
                  eventId: "evt-missing",
                }),
              ],
            ],
            blobStore: makeMissingRowBlobStore(),
            ioExtractionService: realIOService,
            logger,
          });

        const keys = Object.keys(results[0]!.resolvedSpans[0]!.spanAttributes);
        expect(keys.every((k) => !k.startsWith(EVENTREF_ATTR_PREFIX))).toBe(true);
      });
    });
  });

  describe("given a result set where one trace fails and others succeed", () => {
    function makeSelectiveBlobStore(goodValue: string): TraceBlobStoreService {
      return blobStoreReading(async ({ eventId, field }: { eventId: string; field: string }) => {
        if (eventId === "evt-bad") {
          throw new BlobNotFoundError(eventId, field, "proj-1");
        }
        return goodValue;
      });
    }

    describe("when resolved as a batch", () => {
      it("resolves the healthy traces and degrades only the failing one", async () => {
        const goodValue = "Y".repeat(80_000);
        const results =
          await TraceOffloadResolutionBatchService.create().resolveOffloadedTracesBatch({
            projectId: "proj-1",
            spansPerTrace: [
              [
                makeSpanWithOutputRef({
                  traceId: "trace-good",
                  spanId: "span-good",
                  eventId: "evt-good",
                }),
              ],
              [
                makeSpanWithOutputRef({
                  traceId: "trace-bad",
                  spanId: "span-bad",
                  eventId: "evt-bad",
                  preview: "bad-preview",
                }),
              ],
            ],
            blobStore: makeSelectiveBlobStore(goodValue),
            ioExtractionService: realIOService,
            logger: createMockLogger(),
          });

        expect(results[0]!.anyResolved).toBe(true);
        expect(results[0]!.keptPreview).toBeUndefined();
        expect(results[0]!.resolvedSpans[0]!.spanAttributes["langwatch.output"]).toBe(goodValue);
        expect(results[1]!.anyResolved).toBe(false);
        expect(results[1]!.keptPreview).toBe(true);
        expect(results[1]!.resolvedSpans[0]!.spanAttributes["langwatch.output"]).toBe(
          "bad-preview",
        );
      });
    });
  });
});

// ---------------------------------------------------------------------------
// Per-trace recall budget — one huge trace must not fill the worker's heap
// ---------------------------------------------------------------------------

describe("TraceOffloadResolutionBatchService.create().resolveOffloadedTracesBatch() — per-trace recall budget", () => {
  describe("given a trace whose offloaded payloads together exceed the trace's recall budget", () => {
    const MIB = 1024 * 1024;
    const EVENT_COUNT = 6;
    const bigValue = "B".repeat(8 * MIB);

    describe("when resolved as a batch, one event read at a time", () => {
      async function resolveHugeTrace() {
        const blobStore = blobStoreReading(async () => bigValue);
        const logger = createMockLogger();
        const spans = Array.from({ length: EVENT_COUNT }, (_v, i) =>
          makeSpanWithOutputRef({
            traceId: "trace-huge",
            spanId: `span-${i}`,
            eventId: `evt-${i}`,
            preview: `preview-${i}`,
          }),
        );

        const results =
          await TraceOffloadResolutionBatchService.create().resolveOffloadedTracesBatch({
            projectId: "proj-1",
            spansPerTrace: [spans],
            blobStore,
            ioExtractionService: realIOService,
            logger,
            concurrency: 1,
          });
        return { blobStore, logger, results };
      }

      it("does not throw and keeps the previews of the spans past the budget", async () => {
        const { results } = await resolveHugeTrace();

        const outputs = results[0]!.resolvedSpans.map(
          (span) => span.spanAttributes["langwatch.output"],
        );
        expect(outputs.filter((output) => output === bigValue).length).toBeGreaterThan(0);
        expect(outputs.filter((output) => output === bigValue).length).toBeLessThan(EVENT_COUNT);
        const kept = outputs.filter((output) => output !== bigValue);
        expect(kept.every((output) => String(output).startsWith("preview-"))).toBe(true);
      });

      it("stops reading events once the budget is spent", async () => {
        const { blobStore } = await resolveHugeTrace();

        expect(eventLogReads(blobStore).mock.calls.length).toBeLessThan(EVENT_COUNT);
      });

      it("does not warn per field for the fields left at their previews", async () => {
        const { logger } = await resolveHugeTrace();

        expect(logger.warn).not.toHaveBeenCalled();
      });
    });
  });
});
