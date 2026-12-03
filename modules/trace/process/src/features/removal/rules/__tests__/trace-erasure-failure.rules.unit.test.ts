/**
 * @vitest-environment node
 * A failed erasure in the request's fold: an owner that gave up turns it failed, a retry clears
 * it (ADR-217). Spec: modules/trace/specs/trace-removal.feature
 */
import { createTenantId, EventUtils } from "@langwatch/eventing";
import {
  TRACE_ERASURE_COMPLETED_EVENT_TYPE,
  TRACE_ERASURE_FAILED_EVENT_TYPE,
  TRACE_ERASURE_OWNERS,
  TRACE_ERASURE_REQUESTED_EVENT_TYPE,
  TRACE_ERASURE_RETRIED_EVENT_TYPE,
  TRACE_ERASURE_TRACES_ERASED_EVENT_TYPE,
  TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import {
  TRACE_ERASURE_AGGREGATE_TYPE,
  TRACE_REMOVAL_EVENT_VERSION,
  type TraceErasureEvent,
} from "../../eventing/trace-removal.events.ts";
import {
  applyErasureRequestEvent,
  failedChunks,
  initialErasureRequestState,
  isErasureComplete,
  nextRetryNumber,
  type TraceErasureRequestState,
} from "../trace-erasure-request.rules.ts";

const REQUEST = "traceerasure_2";
let clock = 1_000;

function event<Type extends TraceErasureEvent["type"]>(
  type: Type,
  data: Extract<TraceErasureEvent, { type: Type }>["data"],
): TraceErasureEvent {
  clock += 1_000;
  return EventUtils.createEvent<TraceErasureEvent>({
    aggregateType: TRACE_ERASURE_AGGREGATE_TYPE,
    aggregateId: REQUEST,
    tenantId: createTenantId("organization-1"),
    type,
    version: TRACE_REMOVAL_EVENT_VERSION,
    data,
    occurredAt: clock,
  } as never);
}

const filed = [
  event(TRACE_ERASURE_REQUESTED_EVENT_TYPE, {
    requestId: REQUEST,
    organizationId: "organization-1",
    requestedByUserId: "user-ana",
    reference: null,
    subject: { kind: "traces", userId: null },
    source: "table",
    projectIds: ["support-agent"],
    traceCount: 2,
  }),
  ...[0, 1].map((index) =>
    event(TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE, {
      requestId: REQUEST,
      organizationId: "organization-1",
      projectId: "support-agent",
      requestedByUserId: "user-ana",
      traceIds: [`t${index}`],
      chunk: { index, count: 2 },
    }),
  ),
];
const erased = (chunkIndex: number) =>
  TRACE_ERASURE_OWNERS.map((owner) =>
    event(TRACE_ERASURE_TRACES_ERASED_EVENT_TYPE, {
      requestId: REQUEST,
      projectId: "support-agent",
      owner,
      chunkIndex,
      erasedTraceCount: 1,
    }),
  );
const failed = event(TRACE_ERASURE_FAILED_EVENT_TYPE, {
  requestId: REQUEST,
  projectId: "support-agent",
  owner: "trace",
  chunkIndex: 1,
  traceIds: ["t1"],
  reason: "ClickHouse refused the delete",
});
const retried = (retry: number) =>
  event(TRACE_ERASURE_RETRIED_EVENT_TYPE, {
    requestId: REQUEST,
    retriedByUserId: "user-ana",
    retry,
    chunks: [{ projectId: "support-agent", chunkIndex: 1 }],
  });

const fold = (events: (TraceErasureEvent | TraceErasureEvent[])[]): TraceErasureRequestState =>
  events.flat().reduce(applyErasureRequestEvent, initialErasureRequestState());

describe("given a request whose second chunk failed after its retries", () => {
  const failedState = fold([...filed, erased(0), failed]);

  /** @scenario An erasure whose retries run out reads Failed */
  it("reads failed, logs the reason once and names the failed chunk with its traces", () => {
    expect(failedState.status).toBe("failed");
    expect(failedState.timeline.at(-1)).toMatchObject({
      kind: "failed",
      projectId: "support-agent",
      owner: "trace",
      detail: "ClickHouse refused the delete",
    });
    expect(fold([...filed, erased(0), failed, failed]).timeline).toEqual(failedState.timeline);
    expect(failedChunks({ progress: failedState.progress })).toEqual([
      {
        projectId: "support-agent",
        traceIds: ["t1"],
        chunk: { index: 1, count: 2 },
        owners: ["trace"],
      },
    ]);
    expect(isErasureComplete(failedState)).toBe(false);
  });

  describe("when another owner gives up on the same chunk", () => {
    it("names both owners, so a retry marks the chunk again for those two only", () => {
      const evaluationFailed = event(TRACE_ERASURE_FAILED_EVENT_TYPE, {
        requestId: REQUEST,
        projectId: "support-agent",
        owner: "evaluation",
        chunkIndex: 1,
        traceIds: ["t1"],
        reason: "evaluation_runs refused the delete",
      });
      const state = fold([...filed, erased(0), failed, evaluationFailed]);
      expect(state.status).toBe("failed");
      expect(failedChunks({ progress: state.progress })).toEqual([
        {
          projectId: "support-agent",
          traceIds: ["t1"],
          chunk: { index: 1, count: 2 },
          owners: ["trace", "evaluation"],
        },
      ]);
    });
  });

  describe("when an admin retries it and the chunk is erased", () => {
    /** @scenario Retrying a failed erasure marks its failed traces again and finishes it */
    it("goes back to erasing, then completes, and the next retry carries a new number", () => {
      const retrying = fold([...filed, erased(0), failed, retried(1)]);
      expect(retrying.status).toBe("erasing");
      expect(failedChunks({ progress: retrying.progress })).toEqual([]);
      expect(nextRetryNumber({ timeline: retrying.timeline })).toBe(2);

      const allErased = fold([...filed, erased(0), failed, retried(1), erased(1)]);
      expect(isErasureComplete(allErased)).toBe(true);
      const done = applyErasureRequestEvent(
        allErased,
        event(TRACE_ERASURE_COMPLETED_EVENT_TYPE, { requestId: REQUEST, erasedTraceCount: 2 }),
      );
      expect(done.status).toBe("done");
    });
  });

  describe("when the retry arrives for a request that is not failed", () => {
    it("changes nothing", () => {
      const erasing = fold([...filed, erased(0)]);
      expect(applyErasureRequestEvent(erasing, retried(1))).toEqual(erasing);
    });
  });
});

describe("given two owners failing on the same chunk", () => {
  const mediaFailed = event(TRACE_ERASURE_FAILED_EVENT_TYPE, {
    requestId: REQUEST,
    projectId: "support-agent",
    owner: "stored-object",
    chunkIndex: 1,
    traceIds: ["t1"],
    reason: "Object storage refused the delete",
  });

  it("logs one failed line per owner, each naming its owner", () => {
    const state = fold([...filed, erased(0), failed, mediaFailed, mediaFailed]);
    const failures = state.timeline.filter((entry) => entry.kind === "failed");
    expect(failures.map((entry) => entry.owner)).toEqual(["trace", "stored-object"]);
  });
});
