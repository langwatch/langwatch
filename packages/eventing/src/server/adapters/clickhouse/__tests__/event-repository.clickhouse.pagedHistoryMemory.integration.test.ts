/** @vitest-environment node */

/**
 * A page of a long history from a real ClickHouse event log: flat memory as the history grows,
 * every event once in page order, and no page cut short by an event stored mid-read.
 * Spec: packages/eventing/specs/durable-handoff.feature
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  compareEventLogPagePositions,
  type EventLogPageCursor,
} from "../../../../stores/event-log-page-order.ts";
import type { EventRecord } from "../../../../stores/repositories/eventRepository.types.ts";
import {
  AGGREGATE_TYPE,
  type EventLogHistory,
  MIB,
  PAGE,
  positionOf,
  startEventLogHistory,
} from "./event-log-history.fixture.ts";

const tenantId = `${randomUUID()}-paged-history`;
const SHORT = 10_000;
const LONG = 50_000;
/** Keys stored twice, in a later part, as an unmerged re-send leaves them. */
const RESENT = 300;
const RACED = 16;
const RACED_PAGE = 8;
/** ClickHouse waits this long before each parts snapshot a read takes (a debug setting). */
const SNAPSHOT_DELAY_MS = 5_000;

let history: EventLogHistory;

/** The first page of an aggregate's history and the memory it took. */
async function firstPage({ aggregateId }: { aggregateId: string }) {
  const tags: string[] = [];
  const page = await history.repositoryTagging({ tags }).getEventRecordsUpToPaged({
    tenantId,
    aggregateType: AGGREGATE_TYPE,
    aggregateId,
    upToTimestamp: Number.MAX_SAFE_INTEGER,
    upToEventId: "~",
    after: undefined,
    limit: PAGE,
  });
  return { page, peakBytes: await history.peakMemoryOf(tags) };
}

beforeAll(async () => {
  history = await startEventLogHistory({ suite: "eventing-paged-history-memory", tenantId });
}, 180_000);

afterAll(async () => {
  await history?.stop();
});

describe("a paged history read over the ClickHouse event log", () => {
  describe("when the aggregate's history grows fivefold over the same parts", () => {
    const short = `${tenantId}-short`;
    const long = `${tenantId}-long`;

    beforeAll(async () => {
      await history.storeHistory({ aggregateId: short, events: SHORT });
      await history.storeHistory({ aggregateId: long, events: LONG });
    }, 180_000);

    /** @scenario "A history page reads only its own events however long the history grows" */
    it("reads the first page in about the memory it took before", async () => {
      const before = await firstPage({ aggregateId: short });
      const after = await firstPage({ aggregateId: long });

      expect(before.page).toHaveLength(PAGE);
      expect(after.page).toHaveLength(PAGE);
      expect(before.peakBytes).toBeGreaterThan(0);
      expect(after.peakBytes).toBeGreaterThan(0);
      expect(after.peakBytes - before.peakBytes).toBeLessThan(16 * MIB);
    });
  });

  describe("when some of the aggregate's keys were stored twice", () => {
    const aggregateId = `${tenantId}-resent`;

    beforeAll(async () => {
      await history.storeHistory({ aggregateId, events: SHORT, resent: RESENT });
    }, 180_000);

    /** @scenario "A history page reads only its own events however long the history grows" */
    it("returns every stored copy once, in page order, across the pages", async () => {
      const repository = history.repositoryTagging();
      const read: EventRecord[] = [];
      let after: EventLogPageCursor | undefined;
      for (;;) {
        const page = await repository.getEventRecordsUpToPaged({
          tenantId,
          aggregateType: AGGREGATE_TYPE,
          aggregateId,
          upToTimestamp: Number.MAX_SAFE_INTEGER,
          upToEventId: "~",
          after,
          limit: PAGE,
        });
        read.push(...page);
        if (page.length < PAGE) break;
        after = positionOf(page.at(-1)!);
      }

      const stored = [
        ...Array.from({ length: SHORT }, (_, index) => history.recordOf({ aggregateId, index })),
        ...Array.from({ length: RESENT }, (_, index) =>
          history.recordOf({ aggregateId, index, copy: 1 }),
        ),
      ].map(positionOf);
      expect(read.map(positionOf)).toEqual(stored.toSorted(compareEventLogPagePositions));
    });
  });

  describe("when an event is stored between the snapshots a page read takes", () => {
    const aggregateId = `${tenantId}-raced`;

    beforeAll(async () => {
      await history.storeHistory({ aggregateId, events: RACED });
    }, 180_000);

    /** @scenario "A history page stays whole while events are stored during its read" */
    it("still returns a whole page, so the walk does not end early", async () => {
      const reading = history
        .repositoryTagging({
          settings: { merge_tree_storage_snapshot_sleep_ms: SNAPSHOT_DELAY_MS },
        })
        .getEventRecordsUpToPaged({
          tenantId,
          aggregateType: AGGREGATE_TYPE,
          aggregateId,
          upToTimestamp: Number.MAX_SAFE_INTEGER,
          upToEventId: "~",
          after: undefined,
          limit: RACED_PAGE,
        });
      // Meant to land between a first and a second snapshot, under the lowest key there is.
      await new Promise((resolve) => setTimeout(resolve, SNAPSHOT_DELAY_MS * 1.5));
      const raced = { ...history.recordOf({ aggregateId, index: RACED }), IdempotencyKey: "key-" };
      await history.repositoryTagging().insertEventRecords([raced]);

      const stored = Array.from({ length: RACED }, (_, index) =>
        history.recordOf({ aggregateId, index }),
      );
      const firstPageOf = (records: EventRecord[]) =>
        records.map(positionOf).toSorted(compareEventLogPagePositions).slice(0, RACED_PAGE);
      // A slow server may snapshot after the insert: the page then holds it, still whole.
      expect([firstPageOf(stored), firstPageOf([...stored, raced])]).toContainEqual(
        (await reading).map(positionOf),
      );
    }, 30_000);
  });
});
