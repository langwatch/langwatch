import type { TraceSummaryData, TraceProcessingEvent } from "@langwatch/trace-contract";
import {
  ORIGIN_RESOLVED_EVENT_TYPE,
  passesTraceOriginGuards,
  SPAN_RECEIVED_EVENT_TYPE,
  withResolvedOrigin,
} from "@langwatch/trace-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const NOW = new Date("2026-07-18T12:00:00.000Z").getTime();

function event(overrides: Partial<TraceProcessingEvent> = {}): TraceProcessingEvent {
  return {
    id: "event-1",
    aggregateId: "trace-1",
    aggregateType: "trace",
    tenantId: "project-1",
    occurredAt: NOW,
    createdAt: NOW,
    type: SPAN_RECEIVED_EVENT_TYPE,
    version: "2025-01-14",
    data: {},
    ...overrides,
  } as TraceProcessingEvent;
}

function fold(overrides: Partial<TraceSummaryData> = {}): TraceSummaryData {
  return {
    traceId: "trace-1",
    occurredAt: NOW,
    blockedByGuardrail: false,
    computedOutput: "answer",
    attributes: { "langwatch.origin": "application" },
    ...overrides,
  } as TraceSummaryData;
}

describe("passesTraceOriginGuards", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("given a recent message event on a recent resolved trace", () => {
    it("admits span and origin-resolution events", () => {
      expect(passesTraceOriginGuards(event(), fold())).toBe(true);
      expect(passesTraceOriginGuards(event({ type: ORIGIN_RESOLVED_EVENT_TYPE }), fold())).toBe(
        true,
      );
    });
  });

  describe("given an event written more than one hour ago (a replay)", () => {
    it("rejects it", () => {
      const written = NOW - 60 * 60 * 1000 - 1;
      expect(
        passesTraceOriginGuards(event({ occurredAt: written, createdAt: written }), fold()),
      ).toBe(false);
    });
  });

  describe("given a derived trace event", () => {
    it("rejects it", () => {
      expect(passesTraceOriginGuards(event({ type: "lw.obs.trace.topic_assigned" }), fold())).toBe(
        false,
      );
    });
  });

  describe("given a trace older than the 24-hour trace-age cap", () => {
    it("rejects a fresh span while admitting a trace just inside the cap", () => {
      expect(
        passesTraceOriginGuards(event(), fold({ occurredAt: NOW - 24 * 60 * 60 * 1000 - 1 })),
      ).toBe(false);
      expect(
        passesTraceOriginGuards(event(), fold({ occurredAt: NOW - 24 * 60 * 60 * 1000 + 1 })),
      ).toBe(true);
    });
  });

  describe("given an old trace with no span start", () => {
    it("judges its age by the storage anchor", () => {
      expect(
        passesTraceOriginGuards(
          event(),
          fold({ occurredAt: 0, storageAnchorMs: NOW - 24 * 60 * 60 * 1000 - 1 }),
        ),
      ).toBe(false);
    });
  });

  describe("given a late origin resolution dated at its trace's start", () => {
    const HOUR = 60 * 60 * 1000;
    const lateResolution = event({
      type: ORIGIN_RESOLVED_EVENT_TYPE,
      occurredAt: NOW - 2 * HOUR,
      createdAt: NOW,
    });

    it("admits it, judging staleness by when the event was written", () => {
      expect(passesTraceOriginGuards(lateResolution, fold({ occurredAt: NOW - 2 * HOUR }))).toBe(
        true,
      );
    });

    it("still rejects the same event replayed more than an hour after it was written", () => {
      const replayed = { ...lateResolution, createdAt: NOW - 2 * HOUR };
      expect(passesTraceOriginGuards(replayed, fold({ occurredAt: NOW - 2 * HOUR }))).toBe(false);
    });
  });

  describe("given an origin resolution the summary has not folded yet", () => {
    it("admits it once the summary carries the origin the event names", () => {
      const resolution = event({ type: ORIGIN_RESOLVED_EVENT_TYPE });
      const unfolded = fold({ attributes: {} });

      expect(passesTraceOriginGuards(resolution, unfolded)).toBe(false);
      expect(passesTraceOriginGuards(resolution, withResolvedOrigin(unfolded, "application"))).toBe(
        true,
      );
    });

    it("never replaces an origin the summary already folded", () => {
      const folded = fold({ attributes: { "langwatch.origin": "simulation" } });

      expect(withResolvedOrigin(folded, "application").attributes["langwatch.origin"]).toBe(
        "simulation",
      );
    });
  });

  describe("given a trace without a usable resolved origin", () => {
    it("rejects unresolved and guardrail-blocked folds", () => {
      expect(passesTraceOriginGuards(event(), fold({ attributes: {} }))).toBe(false);
      expect(
        passesTraceOriginGuards(event(), fold({ blockedByGuardrail: true, computedOutput: null })),
      ).toBe(false);
    });
  });
});
