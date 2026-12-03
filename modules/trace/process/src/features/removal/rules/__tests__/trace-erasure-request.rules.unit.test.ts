/**
 * @vitest-environment node
 * The erasure request's fold: statuses in order, done only once every chunk is erased, and a
 * repeated fact changes nothing (ADR-217). Spec: modules/trace/specs/trace-removal.feature
 */
import { createTenantId, EventUtils } from "@langwatch/eventing";
import {
  TRACE_ERASURE_COMPLETED_EVENT_TYPE,
  TRACE_ERASURE_ERASING_STARTED_EVENT_TYPE,
  TRACE_ERASURE_OWNERS,
  TRACE_ERASURE_REQUESTED_EVENT_TYPE,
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
  erasureProgressPercent,
  initialErasureRequestState,
  isErasureComplete,
  countRemainingTraces,
  type TraceErasureRequestState,
} from "../trace-erasure-request.rules.ts";

const REQUEST = "traceerasure_1";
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

const requested = event(TRACE_ERASURE_REQUESTED_EVENT_TYPE, {
  requestId: REQUEST,
  organizationId: "organization-1",
  requestedByUserId: "user-ana",
  reference: "DSR-2291",
  subject: { kind: "user_id", userId: "cust_8812" },
  source: "settings",
  projectIds: ["support-agent", "triage"],
  traceCount: 3,
});
const marked = (projectId: string, index: number, count: number, traceIds: string[]) =>
  event(TRACE_ERASURE_TRACES_MARKED_EVENT_TYPE, {
    requestId: REQUEST,
    organizationId: "organization-1",
    projectId,
    requestedByUserId: "user-ana",
    traceIds,
    chunk: { index, count },
  });
const started = (projectId: string) =>
  event(TRACE_ERASURE_ERASING_STARTED_EVENT_TYPE, {
    requestId: REQUEST,
    projectId,
    owner: "trace",
  });
const erasedBy = (owner: string, projectId: string, chunkIndex: number, erasedTraceCount: number) =>
  event(TRACE_ERASURE_TRACES_ERASED_EVENT_TYPE, {
    requestId: REQUEST,
    projectId,
    owner,
    chunkIndex,
    erasedTraceCount,
  });
/** One chunk erased by every owner the request waits for. */
const erased = (projectId: string, chunkIndex: number, erasedTraceCount: number) =>
  TRACE_ERASURE_OWNERS.map((owner) => erasedBy(owner, projectId, chunkIndex, erasedTraceCount));
const completed = event(TRACE_ERASURE_COMPLETED_EVENT_TYPE, {
  requestId: REQUEST,
  erasedTraceCount: 3,
});

const fold = (events: (TraceErasureEvent | TraceErasureEvent[])[]): TraceErasureRequestState =>
  events.flat().reduce(applyErasureRequestEvent, initialErasureRequestState());

describe("given an erasure request over two projects, one of them in two chunks", () => {
  const filed = [
    requested,
    marked("support-agent", 0, 2, ["t1"]),
    marked("support-agent", 1, 2, ["t2"]),
    marked("triage", 0, 1, ["t3"]),
  ];

  describe("when the erasure job starts and then finishes", () => {
    /** @scenario The erasure moves through its statuses in order */
    it("goes from marked to erasing to done", () => {
      expect(fold(filed).status).toBe("marked");
      const erasing = fold([...filed, started("support-agent"), erased("support-agent", 0, 1)]);
      expect(erasing.status).toBe("erasing");
      expect(isErasureComplete(erasing)).toBe(false);
      const allErased = fold([
        ...filed,
        started("support-agent"),
        erased("support-agent", 0, 1),
        erased("support-agent", 1, 1),
        started("triage"),
        erased("triage", 0, 1),
      ]);
      expect(isErasureComplete(allErased)).toBe(true);
      expect(allErased.status).toBe("erasing");
      const done = applyErasureRequestEvent(allErased, completed);
      expect(done.status).toBe("done");
      expect(done.finishedAt).toBe(completed.occurredAt);
      expect(done.timeline.map((entry) => entry.kind)).toEqual([
        "requested",
        "marked",
        "erasing_started",
        "project_erased",
        "project_erased",
        "done",
      ]);
    });
  });

  describe("when one chunk of a project is still waiting", () => {
    /** @scenario A failed erasure is retried and never reported done */
    it("is not complete and its progress stays below 100", () => {
      const state = fold([...filed, erased("support-agent", 0, 1), erased("triage", 0, 1)]);
      expect(isErasureComplete(state)).toBe(false);
      expect(erasureProgressPercent(state)).toBe(66);
      expect(countRemainingTraces(state)).toBe(1);
    });
  });

  describe("when trace erased every chunk but the other owners have not reported yet", () => {
    /** @scenario The request is done only when every owner erased every chunk */
    it("is not complete, counts no trace as erased, and is complete once every owner reported", () => {
      const traceOnly = [
        erasedBy("trace", "support-agent", 0, 1),
        erasedBy("trace", "support-agent", 1, 1),
        erasedBy("trace", "triage", 0, 1),
      ];
      const waiting = fold([...filed, ...traceOnly]);
      expect(isErasureComplete(waiting)).toBe(false);
      expect(waiting.status).toBe("erasing");
      expect(erasureProgressPercent(waiting)).toBe(0);

      const others = TRACE_ERASURE_OWNERS.filter((owner) => owner !== "trace");
      const media = others.flatMap((owner) => [
        erasedBy(owner, "support-agent", 0, 1),
        erasedBy(owner, "support-agent", 1, 1),
        erasedBy(owner, "triage", 0, 1),
      ]);
      expect(isErasureComplete(fold([...filed, ...traceOnly, ...media]))).toBe(true);
    });
  });

  describe("when another owner reports before trace records that erasing started", () => {
    it("reads as erasing and lists the start once", () => {
      const state = fold([
        ...filed,
        erasedBy("evaluation", "triage", 0, 1),
        started("triage"),
        erasedBy("trace", "triage", 0, 1),
        started("support-agent"),
      ]);
      expect(state.status).toBe("erasing");
      expect(state.timeline.map((entry) => entry.kind)).toEqual([
        "requested",
        "marked",
        "erasing_started",
      ]);
    });
  });

  describe("when a fact is delivered twice", () => {
    it("folds to the same request", () => {
      const triageErased = erased("triage", 0, 1);
      const once = fold([...filed, triageErased]);
      const twice = fold([...filed, triageErased, triageErased]);
      expect(twice.erasedTraceCount).toBe(once.erasedTraceCount);
      expect(twice.timeline).toEqual(once.timeline);
    });
  });
});

describe("given the record of a request for a user ID", () => {
  /** @scenario The erasure record keeps the user ID as typed and no trace content */
  it("keeps the user ID, the projects, the count and who asked, and no trace content", () => {
    const state = fold([requested, marked("support-agent", 0, 1, ["t1"])]);
    expect(state).toMatchObject({
      subjectUserId: "cust_8812",
      projectIds: ["support-agent", "triage"],
      traceCount: 3,
      requestedByUserId: "user-ana",
      reference: "DSR-2291",
    });
    expect(JSON.stringify(state)).not.toMatch(/input|output|span/i);
  });
});
