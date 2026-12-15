/**
 * An event_log insert spanning many weeks stays out of the shared async-insert flush.
 * Spec: packages/eventing/specs/event-log-insert-partitions.feature
 */
import {
  createEventingRetentionConfiguration,
  EventingClickHouseEventRepository,
  type EventingClickHouseClient,
} from "@langwatch/eventing/server";
import { clickHouseClientDouble } from "@langwatch/test-harness/client-doubles/clickhouse";
import { describe, expect, it, vi } from "vitest";

import type { EventRecord } from "../../../../stores/repositories/eventRepository.types.ts";
import { eventLogWeekBlocks, eventLogWeekOf } from "../event-log-week-blocks.ts";

const WEEK_MS = 7 * 86_400_000;
/** Sunday 2026-12-06 00:00:00 UTC, the first moment of a toYearWeek week. */
const A_SUNDAY = Date.UTC(2026, 11, 6);

type SentInsert = Parameters<EventingClickHouseClient["insert"]>[0];

function recordAt({
  occurredAt,
  index,
  tenantId = "tenant",
}: {
  occurredAt: number | null;
  index: number;
  tenantId?: string;
}): EventRecord {
  return {
    TenantId: tenantId,
    AggregateType: "thing",
    AggregateId: `thing-${index}`,
    EventId: `${tenantId}-event-${index}`,
    EventTimestamp: A_SUNDAY,
    EventOccurredAt: occurredAt,
    EventType: "lw.test.thing_happened",
    EventVersion: "2026-12-13",
    EventPayload: {},
    ProcessingTraceparent: "",
    IdempotencyKey: `${tenantId}-key-${index}`,
  };
}

type ClickHouseInsert = Parameters<ReturnType<typeof clickHouseClientDouble>["insert"]>[0];

/** What the repository sent: JSON rows, with the tenant set it declared. */
function sentInsert(insert: ClickHouseInsert): SentInsert {
  const { table, values, format, clickhouse_settings: settings = {} } = insert;
  if (!Array.isArray(values) || format !== "JSONEachRow") {
    throw new Error("expected an insert of JSONEachRow rows");
  }
  const clickhouseSettings = Object.fromEntries(
    Object.entries(settings).filter(
      (entry): entry is [string, number] => typeof entry[1] === "number",
    ),
  );
  const tenantIds = "tenantIds" in insert ? insert.tenantIds : undefined;
  if (
    tenantIds !== undefined &&
    !(Array.isArray(tenantIds) && tenantIds.every((id) => typeof id === "string"))
  ) {
    throw new Error("expected tenantIds to be a list of tenant ids");
  }
  return { table, values, format, clickhouse_settings: clickhouseSettings, tenantIds };
}

/** The ClickHouse double, recording each insert it is sent; any other call fails the test. */
function recordingClient(
  onInsert: (insert: SentInsert) => Promise<void> | void,
): EventingClickHouseClient {
  return clickHouseClientDouble({
    insert: async (insert: ClickHouseInsert) => {
      await onInsert(sentInsert(insert));
      return undefined;
    },
  });
}

async function inserted(records: EventRecord[]): Promise<SentInsert[]> {
  const sent: SentInsert[] = [];
  const client = recordingClient((insert) => {
    sent.push(insert);
  });
  const repository = EventingClickHouseEventRepository.create({
    resolveClient: async () => client,
    retention: createEventingRetentionConfiguration({ defaultRetentionDays: 49 }),
  });
  await repository.insertEventRecords(records);
  return sent;
}

describe("EventingClickHouseEventRepository.insertEventRecords", () => {
  describe("when every event occurred in the same week", () => {
    /** @scenario "Events of one week join the shared async-insert flush as before" */
    it("sends one async insert that waits for its flush", async () => {
      const records = [0, 1, 2].map((day) =>
        recordAt({ occurredAt: A_SUNDAY + day * 86_400_000, index: day }),
      );

      const sent = await inserted(records);

      expect(sent).toHaveLength(1);
      expect(sent[0]!.values.map((row) => row.EventId)).toEqual([
        "tenant-event-0",
        "tenant-event-1",
        "tenant-event-2",
      ]);
      expect(sent[0]!.clickhouse_settings).toEqual({
        async_insert: 1,
        wait_for_async_insert: 1,
        async_insert_deduplicate: 0,
        input_format_json_throw_on_bad_escape_sequence: 0,
      });
    });
  });

  describe("when the events occurred across several weeks", () => {
    /** @scenario "Events of several weeks are inserted on their own, outside the shared flush" */
    it("sends them synchronously", async () => {
      const records = [0, 1, 2].map((week) =>
        recordAt({ occurredAt: A_SUNDAY - week * WEEK_MS, index: week }),
      );

      const sent = await inserted(records);

      expect(sent).toHaveLength(1);
      expect(sent[0]!.values).toHaveLength(3);
      expect(sent[0]!.clickhouse_settings).toEqual({
        async_insert: 0,
        input_format_json_throw_on_bad_escape_sequence: 0,
      });
    });
  });

  describe("when the events span more than 100 weeks", () => {
    /** @scenario "Events spanning more than 100 weeks are inserted in week-bounded blocks" */
    it("sends synchronous blocks of at most 50 weeks, every event exactly once", async () => {
      const records = Array.from({ length: 240 }, (_, index) =>
        recordAt({ occurredAt: A_SUNDAY - (index % 120) * WEEK_MS + index, index }),
      );

      const sent = await inserted(records);

      expect(sent.map((insert) => insert.values.length)).toEqual([100, 100, 40]);
      for (const insert of sent) {
        expect(insert.clickhouse_settings.async_insert).toBe(0);
        const weeks = new Set(insert.values.map((row) => eventLogWeekOf(row.EventOccurredAt)));
        expect(weeks.size).toBeLessThanOrEqual(50);
      }
      const sentIds = sent.flatMap((insert) => insert.values.map((row) => row.EventId));
      expect(sentIds).toHaveLength(records.length);
      expect(new Set(sentIds)).toEqual(new Set(records.map((row) => row.EventId)));
      const blockOfWeek = new Map<number | null, number>();
      sent.forEach((insert, block) => {
        for (const row of insert.values) {
          const week = eventLogWeekOf(row.EventOccurredAt);
          expect(blockOfWeek.get(week) ?? block).toBe(block);
          blockOfWeek.set(week, block);
        }
      });
    });
  });
});

describe("EventingClickHouseEventRepository folded appends across many weeks", () => {
  /** @scenario "A folded insert split into week blocks declares only each block's own tenants" */
  it("resolves and declares each block by the tenants it carries", async () => {
    const sent: {
      resolvedFor: string;
      tenants: string[];
      tenantIds: readonly string[] | undefined;
    }[] = [];
    let release: () => void = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const clientOf = (resolvedFor: string) =>
      recordingClient(async (request) => {
        sent.push({
          resolvedFor,
          tenants: [...new Set(request.values.map((row) => String(row.TenantId)))],
          tenantIds: request.tenantIds,
        });
        await released;
      });
    const repository = EventingClickHouseEventRepository.create({
      resolveClient: async (tenantId) => clientOf(tenantId),
      retention: createEventingRetentionConfiguration({ defaultRetentionDays: 49 }),
      organizationOf: async () => "org",
    });
    const busy = ["t1", "t2", "t3", "t4"].map((tenantId) =>
      repository.insertEventRecords([recordAt({ occurredAt: A_SUNDAY, index: 0, tenantId })]),
    );
    await vi.waitFor(() => expect(sent).toHaveLength(4));
    const historic = Array.from({ length: 50 }, (_, week) =>
      recordAt({ occurredAt: A_SUNDAY - (week + 1) * WEEK_MS, index: week, tenantId: "a" }),
    );
    const folded = [
      repository.insertEventRecords(historic),
      repository.insertEventRecords([recordAt({ occurredAt: A_SUNDAY, index: 0, tenantId: "b" })]),
    ];

    release();
    await Promise.all([...busy, ...folded]);

    expect(sent.slice(4)).toEqual([
      { resolvedFor: "a", tenants: ["a"], tenantIds: undefined },
      { resolvedFor: "b", tenants: ["b"], tenantIds: undefined },
    ]);
  });
});

describe("eventLogWeekBlocks", () => {
  /** @scenario "Events are grouped by the same weeks ClickHouse partitions event_log by" */
  it("splits Saturday night from Sunday morning and keeps unknown times together", () => {
    const records = [
      recordAt({ occurredAt: A_SUNDAY - 1, index: 0 }),
      recordAt({ occurredAt: A_SUNDAY, index: 1 }),
      recordAt({ occurredAt: null, index: 2 }),
      recordAt({ occurredAt: null, index: 3 }),
    ];

    const blocks = eventLogWeekBlocks({ rows: records });

    expect(eventLogWeekOf(A_SUNDAY - 1)).toBe(eventLogWeekOf(A_SUNDAY)! - 1);
    expect(eventLogWeekOf(null)).toBeNull();
    expect(blocks).toEqual([{ weeks: 3, rows: records }]);
  });
});
