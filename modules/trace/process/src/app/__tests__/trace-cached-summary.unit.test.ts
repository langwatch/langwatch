/**
 * The summary the fold cached answers before the summary table does.
 * @see modules/trace/specs/trace-cached-summary.feature
 */
import type { FoldProjectionStore } from "@langwatch/eventing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceSummaryData } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { startedTraceSummary } from "../../__tests__/support/trace-summary.fixture.ts";
import type { TraceRemovalRow } from "../../features/removal/rules/trace-removal.rules.ts";
import { FoldedTraceSummaryReader } from "../trace.app.ts";

const tenantId = "project-1";
const traceId = "trace-1";
const WRITTEN_AT = 1_700_000_000_000;
const stored = startedTraceSummary({ traceId, spanCount: 1 });

function setup({
  cached,
  findRows = async () => [],
}: {
  cached?: TraceSummaryData;
  findRows?: () => Promise<Pick<TraceRemovalRow, "state">[]>;
}) {
  const get = vi.fn(async () => ({ kind: "folded" as const, state: stored }));
  const reader = FoldedTraceSummaryReader.create({
    store: createApiFixture<FoldProjectionStore<TraceSummaryData>>({ get }),
    cache: { findCachedSummary: async () => (cached ? [cached] : []) },
    removals: { findRows: async () => (await findRows()) as TraceRemovalRow[] },
  });
  return { get, find: () => reader.findSummary({ tenantId, traceId }) };
}

describe("given a trace's summary is asked for", () => {
  describe("when the fold cached it", () => {
    /** @scenario "A cached summary answers without a read of the store" */
    it("answers with the cached state, filed where the row is", async () => {
      const cached = startedTraceSummary({ traceId: "", spanCount: 2, createdAt: WRITTEN_AT });
      const { get, find } = setup({ cached });

      await expect(find()).resolves.toMatchObject({
        traceId,
        spanCount: 2,
        storageAnchorMs: WRITTEN_AT,
      });
      expect(get).not.toHaveBeenCalled();
    });

    /** @scenario "A cached summary gives the numbers its row holds" */
    it("rounds what the row rounds, and gives no time of the last event", async () => {
      const cached = startedTraceSummary({
        totalDurationMs: 1200.6,
        timeToFirstTokenMs: 250.4,
        timeToLastTokenMs: 900.5,
        tokensPerSecond: 31.2,
        storageAnchorMs: 0,
        createdAt: WRITTEN_AT,
        LastEventOccurredAt: WRITTEN_AT,
      });

      await expect(setup({ cached }).find()).resolves.toMatchObject({
        totalDurationMs: 1201,
        timeToFirstTokenMs: 250,
        timeToLastTokenMs: 901,
        tokensPerSecond: 31,
        storageAnchorMs: WRITTEN_AT,
        LastEventOccurredAt: 0,
      });
    });
  });

  describe("when the cache holds nothing the store would have written", () => {
    /** @scenario "The store answers a summary the cache cannot" */
    it.each([
      ["nothing", undefined],
      ["a trace with no span yet", startedTraceSummary({ traceId, spanCount: 0 })],
    ])("asks the store for %s", async (_name, cached) => {
      await expect(setup({ cached }).find()).resolves.toBe(stored);
    });
  });

  describe("when the trace was deleted or archived", () => {
    /** @scenario "A deleted or archived trace's summary is never answered from the cache" */
    it.each(["deleted", "archived"] as const)("asks the store once it is %s", async (state) => {
      const cached = startedTraceSummary({ traceId, spanCount: 2 });

      await expect(setup({ cached, findRows: async () => [{ state }] }).find()).resolves.toBe(
        stored,
      );
    });

    /** @scenario "The store answers while the removals cannot be read" */
    it("asks the store when the removals cannot be read", async () => {
      const cached = startedTraceSummary({ traceId, spanCount: 2 });
      const findRows = async () => {
        throw new Error("store down");
      };

      await expect(setup({ cached, findRows }).find()).resolves.toBe(stored);
    });
  });
});
