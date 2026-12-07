/**
 * @vitest-environment node
 * Removal's pure rules: chunking, the erase date and a trace's state from its rows (ADR-217).
 * Spec: modules/trace/specs/trace-removal.feature
 */
import { describe, expect, it } from "vitest";

import {
  chunkTraceIds,
  erasureFloorOf,
  earliestEraseOf,
  retentionEraseOf,
  latestRemovalRows,
  removalStateOf,
  type TraceRemovalRow,
} from "../trace-removal.rules.ts";

const row = (overrides: Partial<TraceRemovalRow>): TraceRemovalRow => ({
  tenantId: "project-1",
  traceId: "trace-1",
  state: "archived",
  occurredAt: 1,
  removedAt: 10,
  removedByUserId: "user-ana",
  eraseAt: 100,
  requestId: "",
  updatedAt: 10,
  ...overrides,
});

describe("erasureFloorOf", () => {
  const week = 7 * 24 * 60 * 60 * 1000;
  const firstSeen = new Map([
    ["a", 10 * week],
    ["b", 12 * week],
  ]);

  it("is a week before the earliest trace was first seen", () => {
    expect(erasureFloorOf({ traceIds: ["b", "a"], firstSeen })).toEqual({ tracesFromMs: 9 * week });
  });

  it("is unknown when one trace's time is, so no owner's read is narrowed", () => {
    expect(erasureFloorOf({ traceIds: ["a", "gone"], firstSeen })).toEqual({});
  });
});

describe("chunkTraceIds", () => {
  it("splits a selection into chunks of the given size, dropping repeats and keeping order", () => {
    expect(chunkTraceIds(["a", "b", "a", "c", "d"], 2)).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
  });

  it("gives no chunk for an empty selection", () => {
    expect(chunkTraceIds([], 2)).toEqual([]);
  });
});

describe("retentionEraseOf", () => {
  it("adds the retention days to the trace's own time", () => {
    const arrived = Date.UTC(2026, 11, 2);
    expect(retentionEraseOf({ occurredAt: arrived, retentionDays: 90 })).toEqual({
      eraseAt: Date.UTC(2027, 2, 2),
    });
  });

  it("answers null when traces are kept forever", () => {
    expect(retentionEraseOf({ occurredAt: 1, retentionDays: 0 })).toEqual({ eraseAt: null });
  });

  it("takes the earliest erase date of a selection, ignoring the kept-forever ones", () => {
    expect(earliestEraseOf([null, 30, 20])).toEqual({ eraseAt: 20 });
    expect(earliestEraseOf([null])).toEqual({ eraseAt: null });
  });
});

describe("latestRemovalRows and removalStateOf", () => {
  it("reads a trace with no row, or a restored one, as visible", () => {
    expect(removalStateOf(undefined).state).toBe("visible");
    const restored = latestRemovalRows([
      row({ updatedAt: 1 }),
      row({ state: "restored", updatedAt: 2 }),
    ]);
    expect(removalStateOf(restored.get("trace-1"))).toEqual({
      state: "visible",
      removedAt: null,
      removedByUserId: null,
      eraseAt: null,
      requestId: null,
    });
  });

  it("answers an archived trace with who archived it, when and its erase date", () => {
    const latest = latestRemovalRows([row({ removedAt: 5, eraseAt: 99 })]);
    expect(removalStateOf(latest.get("trace-1"))).toEqual({
      state: "archived",
      removedAt: 5,
      removedByUserId: "user-ana",
      eraseAt: 99,
      requestId: null,
    });
  });

  it("keeps a deletion final even when a later row says otherwise", () => {
    const latest = latestRemovalRows([
      row({ state: "deleted", requestId: "request-1", eraseAt: null, updatedAt: 5 }),
      row({ state: "restored", updatedAt: 9 }),
    ]);
    expect(removalStateOf(latest.get("trace-1"))).toMatchObject({
      state: "deleted",
      eraseAt: null,
      requestId: "request-1",
    });
  });
});
