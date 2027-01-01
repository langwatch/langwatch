/**
 * @vitest-environment node
 * The repair over a live ClickHouse: which rows its update raises, and that none is lost.
 * Runs on a scratch database.
 * @see modules/data-retention/specs/stored-retention-repair.feature
 */
import type { ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import { routedTestQueryClient } from "@langwatch/clickhouse-client/testing";
import type { ResolvedRetention } from "@langwatch/data-retention-contract";
import { INDEFINITE_EVENT_TYPES } from "@langwatch/data-retention-contract/event-log-retention-policy";
import { createTestLogger } from "@langwatch/test-harness";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  createScratchClickHouse,
  scratchClickHouseUrl,
  type ScratchClickHouse,
} from "../../__tests__/support/clickhouse-scratch.fixture.ts";
import { DECLARED_ID_INDEXES } from "../../__tests__/support/declared-id-indexes.fixture.ts";
import { ClickHouseStoredRetentionRepairRepository } from "../../repositories/clickhouse/clickhouse.stored-retention-repair.repository.ts";
import {
  type StoredRetentionRepairInput,
  StoredRetentionRepairService,
} from "../stored-retention-repair.service.ts";

const DAY_MS = 86_400_000;
const GIB = 1024 ** 3;
const NOW = Date.now();
const LONG = "project-long";
const SHORT = "project-short";
const FOREVER = "project-forever";
const SETTINGS: ReadonlyMap<string, ResolvedRetention> = new Map([
  [LONG, { traces: 371, scenarios: 91, experiments: 182 }],
  [SHORT, { traces: 49, scenarios: 49, experiments: 49 }],
  [FOREVER, { traces: 0, scenarios: 0, experiments: 0 }],
]);
const DELETE_RULE =
  "TTL IF(_retention_days > 0, toDateTime(OccurredAt) + toIntervalDay(_retention_days), toDateTime('2106-01-01')) DELETE";

const TABLES = {
  trace_summaries: {
    columns: "TraceId String, OccurredAt DateTime64(3, 'UTC'), _retention_days UInt16",
    storage: "ReplacingMergeTree PARTITION BY toYYYYMM(OccurredAt) ORDER BY (TenantId, TraceId)",
  },
  event_log: {
    columns:
      "AggregateType String, AggregateId String, EventType String, EventTimestamp UInt64, _retention_days UInt16",
    storage: "MergeTree ORDER BY (TenantId, AggregateId)",
  },
  event_log_id_index: {
    columns:
      "AggregateType String, AggregateId String, ToAt SimpleAggregateFunction(max, UInt64), _retention_days SimpleAggregateFunction(max, UInt16)",
    storage: "AggregatingMergeTree ORDER BY (TenantId, AggregateType, AggregateId)",
  },
  stored_spans_id_index: {
    columns:
      "TraceId String, ToAt SimpleAggregateFunction(max, DateTime64(3, 'UTC')), _retention_days SimpleAggregateFunction(max, UInt16)",
    storage: "AggregatingMergeTree ORDER BY (TenantId, TraceId)",
  },
} as const;
type Table = keyof typeof TABLES;

/** The test machine's own disk may be fuller than the repair accepts. */
function withRoom(stored: ClickHouseStoredRetentionRepairRepository) {
  const onServerOf = stored.onServerOf.bind(stored);
  stored.findDisks = async () => [{ name: "roomy", freeBytes: 90 * GIB, totalBytes: 100 * GIB }];
  stored.onServerOf = (input) => withRoom(onServerOf(input));
  return stored;
}

describe.skipIf(!scratchClickHouseUrl)("repairing stored retention over ClickHouse", () => {
  let clickhouse: ScratchClickHouse;

  beforeAll(async () => {
    clickhouse = await createScratchClickHouse({
      url: scratchClickHouseUrl ?? "",
      prefix: "test_retention_repair",
    });
    for (const [table, { columns, storage }] of Object.entries(TABLES)) {
      await clickhouse.scoped.command({
        query: `CREATE TABLE ${table} (TenantId String, ${columns}) ENGINE = ${storage}`,
      });
    }
  }, 120_000);

  beforeEach(async () => {
    for (const table of Object.keys(TABLES)) {
      await clickhouse.scoped.command({ query: `TRUNCATE TABLE ${table}` });
    }
  });

  afterAll(async () => {
    await clickhouse?.drop();
  });

  const insert = (table: Table, values: Record<string, unknown>[]) =>
    clickhouse.scoped.insert({
      table,
      format: "JSONEachRow",
      clickhouse_settings: { date_time_input_format: "best_effort" },
      values,
    });
  const trace = (TenantId: string, id: string, days: number, ageDays = 5) => ({
    TenantId,
    TraceId: id,
    OccurredAt: new Date(NOW - ageDays * DAY_MS).toISOString(),
    _retention_days: days,
  });
  const read = async (query: string) => {
    const result = await clickhouse.scoped.query({ query, format: "JSONCompactEachRow" });
    return result.json();
  };
  const repair = ({
    apply = true,
    queryClient = clickhouse.queryClient,
    stored = withRoom(
      ClickHouseStoredRetentionRepairRepository.create({ clickhouse: queryClient }),
    ),
    logger,
    ...input
  }: Partial<StoredRetentionRepairInput> & {
    queryClient?: ClickHouseQueryClient;
    stored?: ClickHouseStoredRetentionRepairRepository;
    logger?: ReturnType<typeof createTestLogger>["logger"];
  } = {}) =>
    StoredRetentionRepairService.create({
      stored,
      ...(logger === undefined ? {} : { logger }),
      projects: {
        getResolvedForProjects: async ({ projectIds }) =>
          new Map([...SETTINGS].filter(([projectId]) => projectIds.includes(projectId))),
      },
      hold: { isSwitchedOn: async () => true },
    }).run({ apply, signal: new AbortController().signal, ...input });
  const traceDays = () =>
    read("SELECT TenantId, TraceId, _retention_days FROM trace_summaries ORDER BY ALL");

  describe("given rows of three projects below, on and above their settings in one partition", () => {
    beforeEach(async () => {
      await insert("trace_summaries", [
        trace(LONG, "below", 49),
        trace(LONG, "on", 371),
        trace(SHORT, "above", 371),
        trace(SHORT, "below", 7),
        trace(SHORT, "forever", 0),
        trace(FOREVER, "below", 49),
        trace("project-without-row", "below", 49),
      ]);
    });

    /** @scenario "Rows below their project's setting are raised" */
    /** @scenario "A row on more days than the setting, or kept forever, is left as it is" */
    /** @scenario "Rows of a project that keeps its data forever are kept forever" */
    it("raises each short row to its own project's setting and changes no other", async () => {
      const report = await repair();

      expect(report).toMatchObject({
        partitions: [{ table: "trace_summaries", shortRows: 3, parts: 1, leftRows: 0 }],
        skippedProjects: { "project-without-row": 1 },
      });
      expect(await traceDays()).toEqual([
        [FOREVER, "below", 0],
        [LONG, "below", 371],
        [LONG, "on", 371],
        [SHORT, "above", 371],
        [SHORT, "below", 49],
        [SHORT, "forever", 0],
        ["project-without-row", "below", 49],
      ]);
      await expect(repair()).resolves.toMatchObject({ partitions: [] });
    });

    it("changes nothing without --apply", async () => {
      const before = await traceDays();

      await expect(repair({ apply: false })).resolves.toMatchObject({
        partitions: [{ shortRows: 3, leftRows: 3 }],
      });
      expect(await traceDays()).toEqual(before);
    });
  });

  describe("given a delete rule is put back after the last look for one and before the update runs", () => {
    /** @scenario "Rows an update drops are counted, and the repair stops at once" */
    it("fails with the rows before and after, and updates no other partition", async () => {
      const { logger, lines } = createTestLogger();
      await insert("trace_summaries", [
        ...Array.from({ length: 18 }, (_, at) => trace(LONG, `raised-${at}`, 49, 100)),
        ...Array.from({ length: 2 }, (_, at) => trace(SHORT, `overdue-${at}`, 49, 100)),
      ]);
      await insert("trace_summaries", [trace(LONG, "later", 49, 5)]);
      const stored = withRoom(
        ClickHouseStoredRetentionRepairRepository.create({ clickhouse: clickhouse.queryClient }),
      );
      const send = stored.startRaise.bind(stored);
      const command = (query: string) => clickhouse.scoped.command({ query });
      stored.startRaise = async (input) => {
        await command(
          `ALTER TABLE trace_summaries MODIFY ${DELETE_RULE} SETTINGS materialize_ttl_after_modify = 0`,
        );
        await send(input);
      };

      await expect(repair({ stored, logger, tables: ["trace_summaries"] })).rejects.toThrow(
        "lost 2 rows: 20 before, 18 after in the parts concerned. The table got a delete rule",
      );
      await command("ALTER TABLE trace_summaries REMOVE TTL");

      expect(await traceDays()).toContainEqual([LONG, "later", 49]);
      expect(lines.findLine("warn", "NOT complete: 0 short rows left, 2 rows lost")).toMatchObject({
        lostRows: 2,
        updates: 1,
        unfinishedTables: expect.arrayContaining(["trace_summaries"]),
      });
    });
  });

  describe("given a partition has a part with short rows and a part without one", () => {
    /** @scenario "A part the update does not touch is not taken for a loss" */
    it("checks both parts and reports no loss", async () => {
      const { logger, lines } = createTestLogger();
      await insert("trace_summaries", [trace(LONG, "below", 49)]);
      await insert("trace_summaries", [trace(LONG, "on", 371), trace(LONG, "forever", 0)]);

      await repair({ logger });

      expect(await traceDays()).toHaveLength(3);
      expect(lines.findLine("info", "complete: 0 short rows left, 0 rows lost")).toMatchObject({
        uncheckedUpdates: 0,
        isComplete: true,
      });
    });
  });

  describe("given a part whose every row is past its date", () => {
    /** @scenario "No row is lost when every row of a part is past its date" */
    it("keeps every row", async () => {
      await insert(
        "trace_summaries",
        Array.from({ length: 50 }, (_, at) => trace(LONG, `trace-${at}`, 49, 100)),
      );

      await repair();

      expect(
        await read("SELECT toUInt32(count()), min(_retention_days) FROM trace_summaries"),
      ).toEqual([[50, 371]]);
    });
  });

  describe("given the event log holds events of several kinds", () => {
    /** @scenario "The event log is raised per category" */
    it("raises each to its own category's setting", async () => {
      const event = (fields: Record<string, unknown>) => ({
        TenantId: LONG,
        EventType: "made_up",
        EventTimestamp: NOW,
        _retention_days: 49,
        ...fields,
      });
      await insert("event_log", [
        event({ AggregateId: "1", AggregateType: "trace" }),
        event({ AggregateId: "2", AggregateType: "simulation_run" }),
        event({ AggregateId: "3", AggregateType: "trace", EventType: INDEFINITE_EVENT_TYPES[0] }),
        event({ AggregateId: "4", AggregateType: "made_up_kind" }),
        event({ AggregateId: "5", AggregateType: "trace", TenantId: SHORT }),
      ]);

      await repair();

      expect(
        await read("SELECT AggregateId, _retention_days FROM event_log ORDER BY AggregateId"),
      ).toEqual([
        ["1", 371],
        ["2", 91],
        ["3", 0],
        ["4", 0],
        ["5", 49],
      ]);
    });
  });

  describe("given the event log and its id index hold kinds with a fixed period", () => {
    /** @scenario "An event of a kind with a fixed period keeps it" */
    it("raises the project's other events and leaves the fixed kinds on their days", async () => {
      const kinds = [
        { TenantId: "platform", AggregateType: "signup_card", _retention_days: 90 },
        { TenantId: LONG, AggregateType: "signup_card", _retention_days: 90 },
        { TenantId: "organization-1", AggregateType: "digest_send", _retention_days: 49 },
        { TenantId: LONG, AggregateType: "digest_send", _retention_days: 49 },
        { TenantId: LONG, AggregateType: "trace", _retention_days: 49 },
      ].map((kind) => ({ ...kind, AggregateId: "1" }));
      await insert(
        "event_log",
        kinds.map((kind) => ({ ...kind, EventType: "made_up", EventTimestamp: NOW })),
      );
      await insert(
        "event_log_id_index",
        kinds.map((kind) => ({ ...kind, ToAt: NOW })),
      );

      const report = await repair();

      expect(report).toMatchObject({
        partitions: [
          { table: "event_log", shortRows: 1, leftRows: 0 },
          { table: "event_log_id_index", shortRows: 1, leftRows: 0 },
        ],
        skippedProjects: {},
      });
      for (const table of ["event_log", "event_log_id_index"]) {
        expect(
          await read(
            `SELECT AggregateType, TenantId, _retention_days FROM ${table} ORDER BY AggregateType, _retention_days, TenantId = '${LONG}'`,
          ),
        ).toEqual([
          ["digest_send", "organization-1", 49],
          ["digest_send", LONG, 49],
          ["signup_card", "platform", 90],
          ["signup_card", LONG, 90],
          ["trace", LONG, 371],
        ]);
      }
    });
  });

  describe("given the index row of a trace that holds a never-expiring event", () => {
    /** @scenario "The index row of a never-expiring event is kept forever" */
    it("keeps that row forever and puts another trace's on the setting", async () => {
      const row = (AggregateId: string) => ({
        TenantId: LONG,
        AggregateType: "trace",
        AggregateId,
        _retention_days: 49,
      });
      await insert("event_log", [
        { ...row("kept"), EventType: INDEFINITE_EVENT_TYPES[0], EventTimestamp: NOW },
        { ...row("other"), EventType: "made_up", EventTimestamp: NOW },
      ]);
      await insert("event_log_id_index", [
        { ...row("kept"), ToAt: NOW },
        { ...row("other"), ToAt: NOW },
      ]);

      await repair();

      expect(
        await read(
          "SELECT AggregateId, _retention_days FROM event_log_id_index ORDER BY AggregateId",
        ),
      ).toEqual([
        ["kept", 65_535],
        ["other", 371],
      ]);
      // Its last update reads the event log again, and changes no part.
      await expect(repair({ tables: ["event_log_id_index"] })).resolves.toMatchObject({
        partitions: [],
      });
    });
  });

  describe("given an id index holds rows below its source's setting", () => {
    /** @scenario "An id index is raised with its source" */
    it("raises them, and marks forever with its highest value", async () => {
      const indexed = (TenantId: string, days: number) => ({
        TenantId,
        TraceId: "trace-1",
        ToAt: new Date(NOW).toISOString(),
        _retention_days: days,
      });
      await insert("stored_spans_id_index", [
        indexed(LONG, 49),
        indexed(SHORT, 65_535),
        indexed(FOREVER, 49),
        indexed("", 49),
      ]);

      await repair();

      expect(
        await read("SELECT TenantId, _retention_days FROM stored_spans_id_index ORDER BY TenantId"),
      ).toEqual([
        ["", 49],
        [FOREVER, 65_535],
        [LONG, 371],
        [SHORT, 65_535],
      ]);
    });
  });

  describe("given a compact part and the server's own disks", () => {
    it("names what an update would write and the space every replica has", async () => {
      const stored = ClickHouseStoredRetentionRepairRepository.create({
        clickhouse: clickhouse.queryClient,
      });
      await insert("trace_summaries", [trace(LONG, "below", 49)]);
      const [partitionId = ""] = await stored.findPartitionIds({ table: "trace_summaries" });
      const [[bytes]] = (await read(
        "SELECT toUInt32(bytes_on_disk) FROM system.parts WHERE database = currentDatabase() AND active",
      )) as [[number]];

      await expect(stored.findParts({ table: "trace_summaries", partitionId })).resolves.toEqual([
        expect.objectContaining({ rewriteBytes: bytes }),
      ]);
      const [disk] = await stored.findDisks();
      expect(disk?.totalBytes).toBeGreaterThan(disk?.freeBytes ?? Infinity);
    });
  });

  describe("given a partition of two parts", () => {
    /** @scenario "One part of a partition can be read by itself" */
    it("answers one part's rows, and none for a part that is gone", async () => {
      const stored = ClickHouseStoredRetentionRepairRepository.create({
        clickhouse: clickhouse.queryClient,
      });
      await clickhouse.scoped.command({ query: "SYSTEM STOP MERGES trace_summaries" });
      try {
        await insert("trace_summaries", [trace(LONG, "first", 49)]);
        await insert("trace_summaries", [trace(SHORT, "second", 7), trace(SHORT, "third", 7)]);
        const [partitionId = ""] = await stored.findPartitionIds({ table: "trace_summaries" });
        const partition = { table: "trace_summaries", partitionId };
        const whole = await stored.countPartition(partition);
        const { part = "" } = whole.find(({ projectId }) => projectId === SHORT) ?? {};

        expect(whole).toHaveLength(2);
        await expect(stored.countPartition({ ...partition, part })).resolves.toEqual([
          { projectId: SHORT, retentionClass: null, part, retentionDays: 7, rows: 2 },
        ]);
        await expect(stored.countPartition({ ...partition, part: "gone" })).resolves.toEqual([]);
      } finally {
        await clickhouse.scoped.command({ query: "SYSTEM START MERGES trace_summaries" });
      }
    });
  });

  describe("given one of the tables still has its delete rule", () => {
    /** @scenario "A table with a delete rule is never written to" */
    it("names it, keeps its rows as they are, and raises the other tables", async () => {
      await insert("trace_summaries", [trace(LONG, "below", 49)]);
      await clickhouse.scoped.command({
        query: `CREATE TABLE trace_labels (TenantId String, OccurredAt DateTime, _retention_days UInt16) ENGINE = MergeTree ORDER BY TenantId ${DELETE_RULE}`,
      });
      // ClickHouse's own deletes by date would take the row past its date at any moment.
      await clickhouse.scoped.command({ query: "SYSTEM STOP TTL MERGES trace_labels" });
      await clickhouse.scoped.command({
        query: `INSERT INTO trace_labels VALUES ('${LONG}', now() - INTERVAL 60 DAY, 49), ('${LONG}', now(), 49)`,
      });
      const labelDays = () => read("SELECT _retention_days FROM trace_labels");

      await expect(repair({ tables: ["trace_summaries", "trace_labels"] })).rejects.toThrow(
        "delete rule: trace_labels",
      );
      expect(await traceDays()).toEqual([[LONG, "below", 49]]);
      await expect(repair()).resolves.toMatchObject({
        tablesWithDeleteRule: ["trace_labels"],
        partitions: [{ table: "trace_summaries", shortRows: 1, leftRows: 0 }],
      });
      expect(await traceDays()).toEqual([[LONG, "below", 371]]);
      expect(await labelDays()).toEqual([[49], [49]]);

      await clickhouse.scoped.command({ query: "ALTER TABLE trace_labels REMOVE TTL" });
      await expect(repair()).resolves.toMatchObject({ tablesWithDeleteRule: [] });
      expect(await labelDays()).toEqual([[371], [371]]);
      await clickhouse.scoped.command({ query: "DROP TABLE trace_labels" });
    });
  });

  describe("given an organization with a ClickHouse server of its own", () => {
    const OWN = "organizationOwn";
    let own: ScratchClickHouse;
    let routed: ReturnType<typeof routedTestQueryClient>;

    beforeAll(async () => {
      const url = scratchClickHouseUrl ?? "";
      own = await createScratchClickHouse({ url, prefix: "test_retention_repair_own" });
      const { columns, storage } = TABLES.trace_summaries;
      await own.scoped.command({
        query: `CREATE TABLE trace_summaries (TenantId String, ${columns}) ENGINE = ${storage}`,
      });
      const urlOf = async ({ scoped }: ScratchClickHouse) => {
        const result = await scoped.query({
          query: "SELECT currentDatabase() AS name",
          format: "JSONEachRow",
        });
        const [row] = await result.json<{ name: string }>();
        return new URL(row?.name ?? "", url).toString();
      };
      routed = routedTestQueryClient({
        sharedUrl: await urlOf(clickhouse),
        privateUrls: { [OWN]: await urlOf(own) },
        directory: { organizationForTenant: async () => OWN },
      });
      routed.client.declareIdIndexes({ indexes: DECLARED_ID_INDEXES });
    }, 120_000);

    afterAll(async () => {
      await routed?.close();
      await own?.drop();
    });

    /** @scenario "An organization's own ClickHouse server is repaired by itself" */
    it("raises the rows on that server and leaves the shared servers' rows", async () => {
      await insert("trace_summaries", [trace(LONG, "shared", 49)]);
      await own.scoped.insert({
        table: "trace_summaries",
        format: "JSONEachRow",
        clickhouse_settings: { date_time_input_format: "best_effort" },
        values: [trace(LONG, "own", 49)],
      });
      const ownDays = async () => {
        const query = "SELECT TraceId, _retention_days FROM trace_summaries";
        return (await own.scoped.query({ query, format: "JSONCompactEachRow" })).json();
      };
      const queryClient = routed.client;

      await expect(repair({ queryClient, organizationId: OWN })).resolves.toMatchObject({
        partitions: [{ table: "trace_summaries", shortRows: 1, leftRows: 0 }],
      });
      expect(await ownDays()).toEqual([["own", 371]]);
      expect(await traceDays()).toEqual([[LONG, "shared", 49]]);

      await expect(repair({ queryClient, organizationId: "organizationOther" })).rejects.toThrow(
        "organizationOther has no ClickHouse server of its own",
      );
      await repair({ queryClient });
      expect(await traceDays()).toEqual([[LONG, "shared", 371]]);
    });
  });
});
