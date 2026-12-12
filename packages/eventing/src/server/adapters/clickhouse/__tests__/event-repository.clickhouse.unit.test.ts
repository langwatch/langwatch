import {
  createEventingRetentionConfiguration,
  EVENT_LOG_SELECT_COLUMNS,
  EventingClickHouseEventRepository,
  type EventingClickHouseClient,
} from "@langwatch/eventing/server";
import { generate } from "@langwatch/ksuid";
import { describe, expect, it, vi } from "vitest";

import { EventNotFoundError } from "../../../../services/errorHandling.ts";
import { readEventRecord } from "../../../../stores/eventReadSeat.ts";

const retention = createEventingRetentionConfiguration({ defaultRetentionDays: 49 });

function repositoryFor(client: EventingClickHouseClient): EventingClickHouseEventRepository {
  return EventingClickHouseEventRepository.create({
    resolveClient: async () => client,
    retention,
  });
}

/**
 * A client that answers with the stored row projected through the query's own
 * SELECT list, the way ClickHouse does — a mock returning every column
 * regardless can't catch a read that forgets to project one.
 */
function createMockClient(payload: unknown) {
  const storedRow: Record<string, unknown> = {
    EventId: "evt",
    EventTimestamp: 1700000000000,
    EventOccurredAt: 1700000000000,
    EventType: "test.integration.event",
    EventPayload: payload,
    EventVersion: "2025-12-14",
    ProcessingTraceparent: "",
    IdempotencyKey: "",
  };

  return {
    query: vi.fn(async ({ query }: { query: string }) => {
      const selected = Object.keys(storedRow).filter((column) =>
        new RegExp(`\\b${column}\\b`).test(selectListOf(query)),
      );
      const projected = Object.fromEntries(selected.map((column) => [column, storedRow[column]]));
      return { json: vi.fn().mockResolvedValue([projected]) };
    }),
    insert: vi.fn(),
  };
}

/** Everything between `SELECT` and the `FROM` that closes it. */
function selectListOf(query: string): string {
  return /SELECT([\s\S]*?)FROM/.exec(query)?.[1] ?? "";
}

/** The query text the repository sent on its Nth call. */
function queryOf({
  client,
  call = 0,
}: {
  client: EventingClickHouseClient;
  call?: number;
}): string {
  return (client.query as ReturnType<typeof vi.fn>).mock.calls[call]![0].query;
}

describe("EventRepositoryClickHouse.getEventRecords", () => {
  it("converts numeric strings inside parsed objects back to numbers", async () => {
    const client = createMockClient({
      data: {
        value: "42",
        nested: [{ count: "1", message: "keep-me" }],
      },
    });

    const repository = repositoryFor(client);
    const rows = await repository.getEventRecords({
      tenantId: "tenant",
      aggregateType: "agg",
      aggregateId: "id",
    });

    expect(rows[0]?.EventPayload).toEqual({
      data: {
        value: 42,
        nested: [{ count: 1, message: "keep-me" }],
      },
    });
  });

  it("does not parses JSON strings returned by ClickHouse", async () => {
    const client = createMockClient(
      JSON.stringify({
        data: { value: "123.45", text: "still-string" },
      }),
    );

    const repository = repositoryFor(client);
    const rows = await repository.getEventRecords({
      tenantId: "tenant",
      aggregateType: "agg",
      aggregateId: "id",
    });

    expect(rows[0]?.EventPayload).toEqual('{"data":{"value":"123.45","text":"still-string"}}');
  });

  describe("when an occurredAtFromMs lower bound is provided", () => {
    it("adds the EventOccurredAt partition-prune predicate and binds the param", async () => {
      const client = createMockClient({});
      const repository = repositoryFor(client);

      await repository.getEventRecords({
        tenantId: "tenant",
        aggregateType: "trace",
        aggregateId: "id",
        occurredAtFromMs: 1700000000000,
      });

      const call = (client.query as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(call.query).toContain(
        "EventOccurredAt = 0 OR EventOccurredAt >= {occurredAtFromMs:UInt64}",
      );
      expect(call.query_params).toMatchObject({
        occurredAtFromMs: 1700000000000,
      });
    });
  });

  describe("when no usable lower bound is provided", () => {
    it("omits the EventOccurredAt predicate and the param", async () => {
      const client = createMockClient({});
      const repository = repositoryFor(client);

      await repository.getEventRecords({
        tenantId: "tenant",
        aggregateType: "trace",
        aggregateId: "id",
      });

      const call = (client.query as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(call.query).not.toContain("EventOccurredAt >=");
      expect(call.query_params).not.toHaveProperty("occurredAtFromMs");
    });

    it("treats a zero lower bound as unbounded", async () => {
      const client = createMockClient({});
      const repository = repositoryFor(client);

      await repository.getEventRecords({
        tenantId: "tenant",
        aggregateType: "trace",
        aggregateId: "id",
        occurredAtFromMs: 0,
      });

      const call = (client.query as ReturnType<typeof vi.fn>).mock.calls[0]![0];
      expect(call.query).not.toContain("EventOccurredAt >=");
      expect(call.query_params).not.toHaveProperty("occurredAtFromMs");
    });
  });
});

describe("EventRepositoryClickHouse.getEventRecord", () => {
  it("binds the tenant, aggregate and immutable event identity", async () => {
    const client = createMockClient({ value: "expected" });
    const repository = repositoryFor(client);

    await repository.getEventRecord({
      tenantId: "tenant-a",
      aggregateType: "trace",
      aggregateId: "trace-a",
      eventId: "event-a",
    });

    const call = (client.query as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(call.query).toContain("TenantId = {tenantId:String}");
    expect(call.query).toContain("AggregateType = {aggregateType:String}");
    expect(call.query).toContain("AggregateId = {aggregateId:String}");
    expect(call.query).toContain("EventId = {eventId:String}");
    expect(call.query_params).toMatchObject({
      tenantId: "tenant-a",
      aggregateType: "trace",
      aggregateId: "trace-a",
      eventId: "event-a",
    });
  });
});

/**
 * The three reads answer the same record through the same mapping, so a
 * forgotten column decodes as `undefined` rather than failing —
 * `getEventRecords` shipped without `EventVersion` for exactly that reason.
 */
describe("EventRepositoryClickHouse read projections", () => {
  const upToRequest = {
    tenantId: "tenant",
    aggregateType: "trace",
    aggregateId: "id",
    upToTimestamp: 1700000000001,
    upToEventId: "evt",
  };

  describe("given the three reads that rehydrate an event record", () => {
    describe("when any of them runs", () => {
      it("projects every column the record mapper reads", async () => {
        const client = createMockClient({});
        const repository = repositoryFor(client);

        await repository.getEventRecords({
          tenantId: "tenant",
          aggregateType: "trace",
          aggregateId: "id",
        });
        await repository.getEventRecordsUpTo(upToRequest);
        await repository.getEventRecordsUpToPaged({
          ...upToRequest,
          after: undefined,
          limit: 10,
        });

        for (let call = 0; call < 3; call++) {
          expect(queryOf({ client, call })).toContain(EVENT_LOG_SELECT_COLUMNS);
        }
      });
    });

    describe("when a stored event carries a version", () => {
      it("keeps the version on the record every read returns", async () => {
        const client = createMockClient({});
        const repository = repositoryFor(client);

        const [plain] = await repository.getEventRecords({
          tenantId: "tenant",
          aggregateType: "trace",
          aggregateId: "id",
        });
        const [upTo] = await repository.getEventRecordsUpTo(upToRequest);
        const [paged] = await repository.getEventRecordsUpToPaged({
          ...upToRequest,
          after: undefined,
          limit: 10,
        });

        expect(plain?.EventVersion).toBe("2025-12-14");
        expect(upTo?.EventVersion).toBe("2025-12-14");
        expect(paged?.EventVersion).toBe("2025-12-14");
      });
    });
  });
});

/**
 * event_log is ORDER BY (TenantId, AggregateType, AggregateId, IdempotencyKey). A page ordered
 * by EventTimestamp cannot seek, so every page of a long session read the whole session.
 */
describe("EventRepositoryClickHouse paged history read", () => {
  const upTo = {
    tenantId: "tenant",
    aggregateType: "coding_agent_session",
    aggregateId: "session-1",
    upToTimestamp: 1700000000001,
    upToEventId: "evt",
  };

  function pagedCall(client: EventingClickHouseClient): {
    query: string;
    query_params: Record<string, unknown>;
  } {
    return (client.query as ReturnType<typeof vi.fn>).mock.calls[0]![0];
  }

  describe("given the first page", () => {
    /** @scenario "A paged history read seeks through the event log's sort key" */
    it("orders by the sort key's last column and keeps the upper bound as a filter", async () => {
      const client = createMockClient({});

      await repositoryFor(client).getEventRecordsUpToPaged({
        ...upTo,
        after: undefined,
        limit: 10,
      });

      const { query } = pagedCall(client);
      expect(query).toContain("ORDER BY IdempotencyKey ASC, EventTimestamp ASC, EventId ASC");
      expect(query).not.toContain("ORDER BY EventTimestamp");
      expect(query).toContain("EventTimestamp < {upToTimestamp:UInt64}");
      expect(query).not.toContain("afterKey");
    });
  });

  describe("given a later page", () => {
    /** @scenario "A paged history read seeks through the event log's sort key" */
    it("resumes from the cursor's key, with a conjunct the primary index can seek on", async () => {
      const client = createMockClient({});

      await repositoryFor(client).getEventRecordsUpToPaged({
        ...upTo,
        after: { idempotencyKey: "key-7", timestamp: 1700000000000, eventId: "evt-7" },
        limit: 10,
      });

      const { query, query_params } = pagedCall(client);
      expect(query).toContain("AND IdempotencyKey >= {afterKey:String}");
      expect(query).toContain("IdempotencyKey > {afterKey:String}");
      expect(query_params).toMatchObject({
        afterKey: "key-7",
        afterTimestamp: 1700000000000,
        afterEventId: "evt-7",
        limit: 10,
      });
    });
  });
});

describe("EventRepositoryClickHouse full-scan declarations", () => {
  const history = { tenantId: "tenant", aggregateType: "user", aggregateId: "id" };
  const upTo = { ...history, upToTimestamp: 1700000000001, upToEventId: "evt" };
  const declared = expect.objectContaining({ SKIP_COLD_SCAN_CHECK: true });

  /** Runs the three aggregate-history reads, each with or without a lower bound. */
  async function readAllThree({ occurredAtFromMs }: { occurredAtFromMs?: number }) {
    const client = createMockClient({});
    const repository = repositoryFor(client);
    const bound = occurredAtFromMs === undefined ? {} : { occurredAtFromMs };
    await repository.getEventRecords({ ...history, ...bound });
    await repository.getEventRecordsUpTo({ ...upTo, ...bound });
    await repository.getEventRecordsUpToPaged({ ...upTo, ...bound, after: undefined, limit: 10 });
    return client.query;
  }

  describe("given a long-lived aggregate read with no lower bound", () => {
    /** @scenario "An aggregate's unbounded history read is a declared full scan" */
    it("declares every history read a full scan", async () => {
      const query = await readAllThree({});
      for (const call of [1, 2, 3]) expect(query).toHaveBeenNthCalledWith(call, declared);
    });
  });

  describe("given a time-local aggregate read with a lower bound", () => {
    /** @scenario "An aggregate's unbounded history read is a declared full scan" */
    it("declares none of them, so the bound is what prunes", async () => {
      const query = await readAllThree({ occurredAtFromMs: 1700000000000 });
      expect(query).toHaveBeenCalledTimes(3);
      expect(query).not.toHaveBeenCalledWith(declared);
    });
  });
});

describe("EventRepositoryClickHouse over a ready event log index", () => {
  /** An index ready on every target, answering one range for every aggregate it is asked. */
  function indexedRepository({ rows }: { rows: unknown[] }) {
    const query = vi.fn(async () => ({ json: vi.fn().mockResolvedValue(rows) }));
    const client: EventingClickHouseClient = { query, insert: vi.fn() };
    const indexBounds = vi.fn(async () => ({
      n: 1,
      fromMs: 1_600_000_000_000,
      toMs: 1_700_000_000_000,
    }));
    const repository = EventingClickHouseEventRepository.create({
      resolveClient: async () => client,
      retention,
      eventLogIndex: {
        reader: { targetOf: async () => "shared", indexBounds },
        readiness: { isReady: () => true },
      },
    });
    return { repository, query, indexBounds };
  }

  describe("given a read that names its own lower bound", () => {
    /** @scenario "a read that already has a lower bound skips the index" */
    it("reads with that bound and never asks the index", async () => {
      const { repository, query, indexBounds } = indexedRepository({ rows: [] });

      await repository.getEventRecords({
        tenantId: "tenant",
        aggregateType: "trace",
        aggregateId: "trace-1",
        occurredAtFromMs: 1_650_000_000_000,
      });

      expect(indexBounds).not.toHaveBeenCalled();
      expect(query).toHaveBeenCalledWith(
        expect.objectContaining({
          query_params: expect.objectContaining({ occurredAtFromMs: 1_650_000_000_000 }),
        }),
      );
    });
  });

  describe("given an event the indexed stream does not hold", () => {
    /** @scenario "an event missing from its aggregate's indexed stream is read for once" */
    it("answers not found from one index read and one source read, with no fallback", async () => {
      const { repository, query, indexBounds } = indexedRepository({ rows: [] });

      await expect(
        readEventRecord({
          repository,
          tenantId: "tenant",
          aggregateType: "trace",
          aggregateId: "trace-1",
          eventId: generate("event").toString(),
        }),
      ).rejects.toBeInstanceOf(EventNotFoundError);

      expect(indexBounds).toHaveBeenCalledTimes(1);
      expect(query).toHaveBeenCalledTimes(1);
    });
  });
});

describe("EventRepositoryClickHouse appends", () => {
  describe("when an event's text holds a lone surrogate", () => {
    /** @scenario "An event carrying a lone surrogate is stored rather than failing its job" */
    it("asks ClickHouse to keep a bad escape sequence instead of refusing the insert", async () => {
      const client = createMockClient({});

      await repositoryFor(client).insertEventRecords([
        {
          TenantId: "tenant-1",
          AggregateType: "thing",
          AggregateId: "install-\ud800",
          EventId: "evt",
          EventTimestamp: 1700000000000,
          EventOccurredAt: 1700000000000,
          EventType: "lw.test.thing_happened",
          EventVersion: "2026-12-05",
          EventPayload: {},
          ProcessingTraceparent: "",
          IdempotencyKey: "key",
        },
      ]);

      expect(client.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          clickhouse_settings: expect.objectContaining({
            input_format_json_throw_on_bad_escape_sequence: 0,
          }),
        }),
      );
    });
  });
});
