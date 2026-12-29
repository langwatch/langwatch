/**
 * @vitest-environment node
 * Counting stored stamps over a live ClickHouse: which tables are found, the time each is aged by,
 * and what is compared with which setting. Runs on a scratch database.
 * @see modules/data-retention/specs/stored-retention-count.feature
 */
import type { StoredRetentionReport } from "@langwatch/data-retention-contract";
import { INDEFINITE_EVENT_TYPES } from "@langwatch/data-retention-contract/event-log-retention-policy";
import { generate } from "@langwatch/ksuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createScratchClickHouse,
  scratchClickHouseUrl,
  type ScratchClickHouse,
} from "../../__tests__/support/clickhouse-scratch.fixture.ts";
import { ClickHouseStoredRetentionRepository } from "../../repositories/clickhouse/clickhouse.stored-retention.repository.ts";
import { MemoryRetroactiveRetentionRepository } from "../../repositories/memory/memory.retroactive-retention.repository.ts";
import {
  StoredRetentionReadOverLimitError,
  type StoredRetentionStampRow,
} from "../../repositories/stored-retention.repository.ts";
import { mergedStampRows } from "../../rules/stored-retention-count.rules.ts";
import { StoredRetentionCountService } from "../stored-retention-count.service.ts";
import { StoredRetentionReadService } from "../stored-retention-read.service.ts";

const DAY_MS = 86_400_000;
const NOW = Date.now();
const run = generate("test").toString();
const PROJECT = `project-counted-${run}`;
const OTHER = `project-other-${run}`;
const SETTING = { traces: 371, scenarios: 91, experiments: 182 };

const at = (ageDays: number) => new Date(NOW - ageDays * DAY_MS).toISOString();
const dayOf = (ageDays: number) => at(ageDays).slice(0, 10);
const deleteRule = (time: string) =>
  `TTL IF(_retention_days > 0, ${time} + toIntervalDay(_retention_days), toDateTime('2106-01-01')) DELETE`;

const indexDeleteRule = (time: string) =>
  `TTL IF(_retention_days BETWEEN 1 AND 65534, ${time} + toIntervalDay(_retention_days + 7), toDateTime('2106-01-01')) DELETE`;

const TABLES = [
  {
    table: "trace_summaries",
    columns: "OccurredAt DateTime64(3, 'UTC')",
    storage: `PARTITION BY toYearWeek(OccurredAt) ORDER BY TenantId ${deleteRule("toDateTime(OccurredAt)")}`,
  },
  {
    table: "event_log",
    columns: "AggregateType String, AggregateId String, EventType String, EventTimestamp UInt64",
    storage:
      "PARTITION BY toYearWeek(toDateTime64(EventTimestamp / 1000, 3), 2) ORDER BY TenantId " +
      deleteRule("toDateTime(EventTimestamp / 1000)"),
  },
  {
    table: "stored_spans_id_index",
    columns: "TraceId String, ToAt DateTime64(3, 'UTC')",
    storage: `ORDER BY TenantId ${indexDeleteRule("toDateTime(ToAt)")}`,
  },
  {
    table: "event_log_id_index",
    columns: "AggregateType String, AggregateId String, ToAt UInt64",
    storage: `ORDER BY TenantId ${indexDeleteRule("toDateTime(least(intDiv(ToAt, 1000), 4294967295))")}`,
  },
  {
    // In no retention list, and with no rule that deletes by the stamp.
    table: "made_up_sessions",
    columns: "StartedAt DateTime64(3, 'UTC')",
    storage: "PARTITION BY toYearWeek(StartedAt) ORDER BY TenantId",
  },
] as const;

describe.skipIf(!scratchClickHouseUrl)("counting stored retention over ClickHouse", () => {
  let clickhouse: ScratchClickHouse;
  let report: StoredRetentionReport;
  let stored: ClickHouseStoredRetentionRepository;

  beforeAll(async () => {
    clickhouse = await createScratchClickHouse({
      url: scratchClickHouseUrl ?? "",
      prefix: "test_stored_retention",
    });
    const { scoped, queryClient } = clickhouse;
    for (const { table, columns, storage } of TABLES) {
      await scoped.command({
        query: `CREATE TABLE ${table} (TenantId String, ${columns}, _retention_days UInt16) ENGINE = MergeTree ${storage}`,
      });
      // This table alone: rows past their date must still be stored when they are counted.
      if (table !== "made_up_sessions") {
        await scoped.command({ query: `SYSTEM STOP TTL MERGES ${table}` });
      }
    }
    await scoped.command({ query: "CREATE TABLE no_stamp (TenantId String) ENGINE = Memory" });
    await scoped.command({
      query:
        "CREATE TABLE `made-up \\` name` (TenantId String, _retention_days UInt16) " +
        "ENGINE = MergeTree ORDER BY TenantId",
    });
    await scoped.command({
      query: "INSERT INTO `made-up \\` name` VALUES ({projectId:String}, 49)",
      query_params: { projectId: PROJECT },
    });

    const insert = (table: string, values: Record<string, unknown>[]) =>
      scoped.insert({
        table,
        format: "JSONEachRow",
        clickhouse_settings: { date_time_input_format: "best_effort" },
        values: values.map((value) => ({ TenantId: PROJECT, ...value })),
      });
    await insert("trace_summaries", [
      { OccurredAt: at(300), _retention_days: 308 },
      { OccurredAt: at(20), _retention_days: 308 },
      { OccurredAt: at(5), _retention_days: 371 },
      { OccurredAt: at(40), _retention_days: 30 },
      { OccurredAt: at(330), _retention_days: 0 },
      { TenantId: OTHER, OccurredAt: at(12), _retention_days: 7 },
    ]);
    const event = (fields: Record<string, unknown>) => ({
      AggregateId: "aggregate-1",
      EventType: "made_up",
      EventTimestamp: NOW - 10 * DAY_MS,
      ...fields,
    });
    await insert("event_log", [
      event({ AggregateType: "trace", _retention_days: 371 }),
      event({ AggregateType: "simulation_run", _retention_days: 49 }),
      event({ AggregateType: "trace", EventType: INDEFINITE_EVENT_TYPES[0], _retention_days: 49 }),
      event({ AggregateType: "made_up_kind", _retention_days: 0 }),
    ]);
    const span = { TraceId: "trace-1" };
    await insert("stored_spans_id_index", [
      { ...span, ToAt: at(33), _retention_days: 30 },
      { ...span, ToAt: at(38), _retention_days: 30 },
      { ...span, ToAt: at(380), _retention_days: 65_535 },
    ]);
    const indexed = { AggregateId: "aggregate-1", ToAt: NOW - 10 * DAY_MS };
    await insert("event_log_id_index", [
      { ...indexed, AggregateType: "trace", _retention_days: 371 },
      { ...indexed, AggregateType: "made_up_kind", _retention_days: 49 },
    ]);
    await insert("made_up_sessions", [{ StartedAt: at(60), _retention_days: 49 }]);

    stored = ClickHouseStoredRetentionRepository.create({ clickhouse: queryClient });
    const service = StoredRetentionCountService.create({
      reads: StoredRetentionReadService.create({
        stored,
        targets: MemoryRetroactiveRetentionRepository.create(),
      }),
      projects: {
        getResolvedForProjects: async ({ projectIds }) =>
          new Map(projectIds.map((projectId) => [projectId, SETTING])),
      },
      placements: {
        findProjectPlacements: async ({ projectIds }) =>
          projectIds.map((projectId) => ({ projectId, organizationId: "org-1", teamId: "team-1" })),
      },
      meter: {
        countBillableDays: async () =>
          [330, 200, 20].map((ageDays) => ({
            projectId: PROJECT,
            category: "spans" as const,
            day: dayOf(ageDays),
            count: 3,
          })),
      },
      now: () => NOW,
    });
    report = await service.count({ projectIds: [PROJECT], deadlineAtMs: NOW + 60_000 });
  }, 120_000);

  afterAll(async () => {
    await clickhouse?.drop();
  });

  const countOf = (table: string) => report.counts.filter((count) => count.table === table);

  /** @scenario "Every stored stamp is counted beside the project's setting" */
  it("counts each stamp of a table beside the setting", () => {
    expect(countOf("trace_summaries")).toEqual([
      expect.objectContaining({
        settingDays: 371,
        oldestDay: dayOf(330),
        hasDeleteRule: true,
        isListed: true,
      }),
    ]);
    const stamps = countOf("trace_summaries")[0]?.stamps ?? [];
    expect(stamps.map((stamp) => [stamp.retentionDays, stamp.rows, stamp.keepsShorter])).toEqual([
      [0, 1, false],
      [30, 1, true],
      [308, 2, true],
      [371, 1, false],
    ]);
  });

  /** @scenario "Days with metered events and no stored row are answered as gone" */
  it("answers the metered day trace_summaries holds no row of", () => {
    expect(countOf("trace_summaries")[0]?.gone).toEqual({
      meteredDays: 3,
      goneDays: 1,
      goneEvents: 3,
      firstGoneDay: dayOf(200),
      lastGoneDay: dayOf(200),
    });
    expect(countOf("made_up_sessions")[0]?.gone).toBeNull();
  });

  it("counts the same rows a partition at a time", async () => {
    const target = {};
    const table = {
      table: "trace_summaries",
      time: "OccurredAt",
      hasDeleteRule: true,
      graceDays: 0,
    };
    const partitionIds = await stored.findPartitions({ target, table: table.table });
    expect(partitionIds.length).toBeGreaterThan(3);

    const input = { target, table, projectIds: [PROJECT], nowMs: NOW, withDays: true };
    const parts = await Promise.all(
      partitionIds.map((partitionId) => stored.countStamps({ ...input, partitionId })),
    );
    const byStamp = (rows: readonly StoredRetentionStampRow[]) =>
      rows
        .map((row) => ({ ...row, storedDays: row.storedDays?.toSorted() }))
        .toSorted((left, right) => left.retentionDays - right.retentionDays);
    expect(byStamp(mergedStampRows(parts.flat()))).toEqual(
      byStamp(await stored.countStamps(input)),
    );
  });

  it("refuses a read that stops at its time limit as one of too many rows", async () => {
    const { scoped } = clickhouse;
    await scoped.command({
      query:
        "CREATE TABLE made_up_large (TenantId String, _retention_days UInt16) ENGINE = MergeTree ORDER BY tuple()",
    });
    await scoped.command({
      query:
        "INSERT INTO made_up_large SELECT concat('project-', toString(number % 1000)), number % 60000 FROM numbers(3000000)",
    });
    await expect(
      stored.countStamps({
        target: {},
        table: { table: "made_up_large", time: null, hasDeleteRule: false, graceDays: 0 },
        projectIds: Array.from({ length: 1000 }, (_, index) => `project-${index}`),
        nowMs: NOW,
        maxSeconds: 0.001,
      }),
    ).rejects.toBeInstanceOf(StoredRetentionReadOverLimitError);
  });

  it("counts a table whose name has to be quoted", () => {
    expect(countOf("made-up ` name")[0]?.stamps.map((stamp) => stamp.retentionDays)).toEqual([49]);
    expect(report.unread).toEqual([]);
  });

  /** @scenario "Rows already past their date are counted apart" */
  it("counts the rows past their date, and never one kept forever", () => {
    const stamps = countOf("trace_summaries")[0]?.stamps ?? [];
    expect(stamps.map((stamp) => [stamp.retentionDays, stamp.pastDateRows])).toEqual([
      [0, 0],
      [30, 1],
      [308, 0],
      [371, 0],
    ]);
  });

  /** @scenario "The event log is counted per category" */
  it("compares each kind of event with its own setting", () => {
    const kinds = countOf("event_log").map((count) => ({
      retentionClass: count.retentionClass,
      settingDays: count.settingDays,
      oldestDay: count.oldestDay,
      stamps: count.stamps.map((stamp) => [stamp.retentionDays, stamp.keepsShorter]),
    }));
    expect(kinds).toHaveLength(3);
    expect(kinds).toEqual(
      expect.arrayContaining([
        {
          retentionClass: "traces",
          settingDays: 371,
          oldestDay: dayOf(10),
          stamps: [[371, false]],
        },
        {
          retentionClass: "scenarios",
          settingDays: 91,
          oldestDay: dayOf(10),
          stamps: [[49, true]],
        },
        {
          retentionClass: "forever",
          settingDays: 0,
          oldestDay: dayOf(10),
          stamps: [
            [0, false],
            [49, true],
          ],
        },
      ]),
    );
  });

  /** @scenario "An id index is counted beside its source's setting" */
  it("counts an id index beside its source's setting, with a week added to each row", () => {
    expect(countOf("stored_spans_id_index")).toEqual([
      expect.objectContaining({
        retentionClass: "traces",
        settingDays: 371,
        isListed: true,
        hasDeleteRule: true,
        gone: null,
        stamps: [
          { retentionDays: 0, rows: 1, pastDateRows: 0, keepsShorter: false, keepsLonger: true },
          { retentionDays: 30, rows: 2, pastDateRows: 1, keepsShorter: true, keepsLonger: false },
        ],
      }),
    ]);
  });

  /** @scenario "The event log's id index is counted per category" */
  it("compares each kind in the event log's id index with its own setting", () => {
    const kinds = countOf("event_log_id_index").map((count) => [
      count.retentionClass,
      count.settingDays,
      count.stamps.map((stamp) => [stamp.retentionDays, stamp.keepsShorter]),
    ]);
    expect(kinds).toHaveLength(2);
    expect(kinds).toEqual(
      expect.arrayContaining([
        ["traces", 371, [[371, false]]],
        ["forever", 0, [[49, true]]],
      ]),
    );
  });

  /** @scenario "A table in no retention list is counted and marked" */
  it("compares a table no list names with the traces setting", () => {
    expect(countOf("made_up_sessions")).toEqual([
      expect.objectContaining({ retentionClass: "traces", settingDays: 371, isListed: false }),
    ]);
  });

  /** @scenario "A table without its delete rule is counted and marked" */
  it("ages a table without a delete rule by its partitions", () => {
    expect(countOf("made_up_sessions")).toEqual([
      expect.objectContaining({
        hasDeleteRule: false,
        oldestDay: dayOf(60),
        stamps: [
          { retentionDays: 49, rows: 1, pastDateRows: 1, keepsShorter: true, keepsLonger: false },
        ],
      }),
    ]);
  });

  /** @scenario "Another project's rows are not counted" */
  it("counts only the asked project's rows", () => {
    expect(report.unread).toEqual([]);
    expect(report.counts.every((count) => count.projectId === PROJECT)).toBe(true);
    expect(
      report.counts.flatMap((count) => count.stamps).map((stamp) => stamp.retentionDays),
    ).not.toContain(7);
  });
});
