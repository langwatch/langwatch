/**
 * A pass read through the traces view's windowed twin returns exactly the rows the statement as
 * written returns, over traces whose start time moved across the period's edges, and reads a
 * small share of a long history.
 * @see specs/lwql/dedup-window.feature
 */

import type { ClickHouseClient } from "@clickhouse/client";
import type { LangWatchQLPass } from "@langwatch/analytics-contract";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { startMigratedClickHouse } from "../../__tests__/migrated-clickhouse.harness.ts";
import { LangWatchQLViewProvisioningService } from "../../features/provisioning/services/langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import { LangWatchQLPassRunService } from "../../services/langwatch-ql-pass-run.service.ts";
import { langWatchQLPassSql } from "../langwatch-ql-pass-sql.rules.ts";
import { LWQL_VIEW_CATALOG } from "../lwql-view-catalog.rules.ts";

const PERIOD = { from: "2026-08-10 00:00:00", to: "2026-08-11 00:00:00" };
const BEFORE = "2026-08-09 22:00:00";
const INSIDE = "2026-08-10 12:00:00";
const AFTER = "2026-08-11 02:00:00";
const COUNT: LangWatchQLPass = { kind: "count", limit: 1_000_000 };
const KEYS: LangWatchQLPass = { kind: "keys", keyColumns: [], limit: 100 };

type Row = Record<string, unknown>;

interface Read {
  readonly sql: string;
  readonly parameters: Readonly<Record<string, unknown>>;
  readonly queryId?: string;
  readonly settings?: Readonly<Record<string, string | number>>;
}

let ch: ClickHouseClient;
let migratedDatabase: string;

beforeAll(async () => {
  const migrated = await startMigratedClickHouse();
  ch = migrated.client;
  migratedDatabase = migrated.database;
}, 240_000);

/** A database holding the traces view and its twins over an empty table that never merges. */
async function createDatabase(suffix: string): Promise<string> {
  const database = `${migratedDatabase}_${suffix}`;
  await ch.command({ query: `DROP DATABASE IF EXISTS ${database}` });
  await ch.command({ query: `CREATE DATABASE ${database}` });
  // The traces view leaves removed traces out through the removals table beside its source.
  for (const table of ["trace_summaries", "trace_removals"]) {
    await ch.command({
      query: `CREATE TABLE ${database}.${table} AS ${migratedDatabase}.${table}`,
    });
  }
  await ch.command({ query: `SYSTEM STOP MERGES ${database}.trace_summaries` });
  const setup = LangWatchQLViewProvisioningService.create().setupStatements({
    names: {
      database,
      restrictedUser: "unused",
      settingsProfile: "unused",
      keyMapTable: "unused",
      tenantSetting: "custom_unused",
    },
    sourceDatabase: database,
    views: LWQL_VIEW_CATALOG.filter((view) => view.name === "traces"),
    dedup: SHIPPED_LWQL_DEDUP,
  });
  for (const query of setup) await ch.command({ query });
  return database;
}

async function read({ sql, parameters, queryId, settings }: Read): Promise<Row[]> {
  const result = await ch.query({
    query: sql,
    query_params: { ...parameters },
    format: "JSONEachRow",
    clickhouse_settings: { max_threads: 4, ...settings },
    ...(queryId === undefined ? {} : { query_id: queryId }),
  });
  return result.json<Row>();
}

/** The traces of the period, with one more condition when `and` is given. */
const statementOver = ({ database, and }: { database: string; and?: string }) =>
  `SELECT TraceId, TraceName FROM ${database}.traces ` +
  `WHERE OccurredAt >= '${PERIOD.from}' AND OccurredAt < '${PERIOD.to}'` +
  (and === undefined ? "" : ` AND ${and}`);

/** The pass as the service runs it, and every statement it sent. */
async function runPass({
  database,
  sql,
  pass,
  queryId,
  settings = {},
}: {
  database: string;
  sql: string;
  pass: LangWatchQLPass;
  queryId?: string;
  settings?: Read["settings"];
}) {
  const sent: string[] = [];
  const { rows } = await LangWatchQLPassRunService.create().run({
    sql,
    pass,
    database,
    views: LWQL_VIEW_CATALOG,
    query: async (composed) => {
      sent.push(composed.sql);
      const id = queryId === undefined ? {} : { queryId };
      return { rows: await read({ ...composed, ...id, settings }) };
    },
  });
  return { rows, sent };
}

describe("given traces whose start time moved across the edges of a period", () => {
  const VERSIONS: readonly (readonly [traceId: string, version: number, occurredAt: string])[] = [
    ["stays-inside", 1, INSIDE],
    ["stays-before", 1, BEFORE],
    ["stays-after", 1, AFTER],
    ["left-over-the-start", 1, INSIDE],
    ["left-over-the-start", 2, BEFORE],
    ["left-over-the-end", 1, INSIDE],
    ["left-over-the-end", 2, AFTER],
    ["entered-over-the-start", 1, BEFORE],
    ["entered-over-the-start", 2, INSIDE],
    ["entered-over-the-end", 1, AFTER],
    ["entered-over-the-end", 2, INSIDE],
    ["visited-and-left", 1, BEFORE],
    ["visited-and-left", 2, INSIDE],
    ["visited-and-left", 3, "2026-07-01 00:00:00"],
    ["crossed-without-stopping", 1, BEFORE],
    ["crossed-without-stopping", 2, AFTER],
    ["newest-written-twice", 1, INSIDE],
    ["newest-written-twice", 2, INSIDE],
    ["newest-written-twice", 2, INSIDE],
    ["left-and-written-twice", 1, INSIDE],
    ["left-and-written-twice", 2, BEFORE],
    ["left-and-written-twice", 2, BEFORE],
    ["on-the-start", 1, PERIOD.from],
    ["on-the-end", 1, PERIOD.to],
  ];
  const NEWEST_INSIDE = [
    "entered-over-the-end",
    "entered-over-the-start",
    "newest-written-twice",
    "on-the-start",
    "stays-inside",
  ];
  let database: string;

  beforeAll(async () => {
    database = await createDatabase("pass_window");
    // One insert per version, so each is its own part and no read finds them already merged.
    for (const [traceId, version, occurredAt] of VERSIONS) {
      await ch.command({
        query:
          `INSERT INTO ${database}.trace_summaries (TenantId, TraceId, Version, TraceName, OccurredAt, CreatedAt, UpdatedAt) ` +
          `SELECT 'tenant-window', '${traceId}', '${version}', 'v${version}', toDateTime64('${occurredAt}', 3), ` +
          `toDateTime64('${BEFORE}', 3), toDateTime64('${BEFORE}', 3) + toIntervalDay(${version})`,
        // The repeated versions are identical blocks, which the server must store twice.
        clickhouse_settings: { insert_deduplicate: 0 },
      });
    }
  }, 240_000);

  afterAll(async () => {
    await ch.command({ query: `DROP DATABASE IF EXISTS ${database}` });
  });

  describe("when a key pass lists the period", () => {
    /** @scenario "A trace whose start time moved across the period's edge is counted by its newest version" */
    it("lists each trace whose newest version is inside, once, and no other", async () => {
      const sql = statementOver({ database });

      const { rows, sent } = await runPass({ database, sql, pass: KEYS });

      expect(sent).toHaveLength(1);
      expect(sent[0]).toContain("traces__window(");
      expect(rows.map((row) => row.TraceId)).toEqual(NEWEST_INSIDE);
      expect(rows).toEqual(await read(langWatchQLPassSql({ sql, pass: KEYS })));
    });

    /** @scenario "A trace whose start time moved across the period's edge is counted by its newest version" */
    it("never keeps a trace by a value only its older version had", async () => {
      const sql = statementOver({ database, and: "TraceName = 'v1'" });

      const { rows } = await runPass({ database, sql, pass: KEYS });

      expect(rows.map((row) => row.TraceId)).toEqual(["on-the-start", "stays-inside"]);
      expect(rows).toEqual(await read(langWatchQLPassSql({ sql, pass: KEYS })));
    });
  });

  describe("when a count reads the period", () => {
    /** @scenario "A trace whose start time moved across the period's edge is counted by its newest version" */
    it("counts each of those traces once", async () => {
      const sql = statementOver({ database });

      const { rows, sent } = await runPass({ database, sql, pass: COUNT });

      expect(sent[0]).toContain("traces__window(");
      expect(rows.map((row) => Object.values(row).map(Number))).toEqual([[NEWEST_INSIDE.length]]);
      expect(rows).toEqual(await read(langWatchQLPassSql({ sql, pass: COUNT })));
    });
  });

  describe("when a sample reads the period", () => {
    /** @scenario "A trace whose start time moved across the period's edge is counted by its newest version" */
    it("samples from those traces alone", async () => {
      const sql = statementOver({ database });
      const pass: LangWatchQLPass = { kind: "sample", keyColumns: [], limit: 100, buckets: 1 };

      const { rows, sent } = await runPass({ database, sql, pass });

      expect(sent[0]).toContain("traces__window(");
      expect(rows.map((row) => row.TraceId)).toEqual(NEWEST_INSIDE);
      expect(rows).toEqual(await read(langWatchQLPassSql({ sql, pass })));
    });
  });
});

describe("given a server whose local clock repeats the hour of a period's end", () => {
  // Amsterdam reads 02:30 at 00:30 and again at 01:30 UTC on this day.
  const AMSTERDAM = { session_timezone: "Europe/Amsterdam" };
  const STARTS = {
    "before-the-repeat": "2026-10-25 00:15:00",
    "in-the-repeated-hour": "2026-10-25 01:15:00",
    "after-the-end": "2026-10-25 01:45:00",
  };
  let database: string;

  beforeAll(async () => {
    database = await createDatabase("pass_window_zone");
    for (const [traceId, start] of Object.entries(STARTS)) {
      await ch.command({
        query:
          `INSERT INTO ${database}.trace_summaries (TenantId, TraceId, Version, OccurredAt) ` +
          `SELECT 'tenant-window', '${traceId}', '1', toDateTime64('${start}', 3, 'UTC')`,
      });
    }
  }, 240_000);

  afterAll(async () => {
    await ch.command({ query: `DROP DATABASE IF EXISTS ${database}` });
  });

  describe("when a count and a key pass read up to the second of the two hours", () => {
    /** @scenario "A period that ends in a repeated local hour keeps that hour's traces" */
    it("counts and lists the traces of the repeated hour", async () => {
      const sql =
        `SELECT TraceId FROM ${database}.traces ` +
        "WHERE OccurredAt >= toDateTime('2026-10-24 00:00:00', 'UTC') " +
        "AND OccurredAt < toDateTime('2026-10-25 01:30:00', 'UTC')";

      const keys = await runPass({ database, sql, pass: KEYS, settings: AMSTERDAM });
      const count = await runPass({ database, sql, pass: COUNT, settings: AMSTERDAM });

      expect(keys.sent[0]).toContain("traces__window(");
      expect(keys.rows.map((row) => row.TraceId)).toEqual([
        "before-the-repeat",
        "in-the-repeated-hour",
      ]);
      expect(count.rows.map((row) => Object.values(row).map(Number))).toEqual([[2]]);
      const asWritten = langWatchQLPassSql({ sql, pass: KEYS });
      expect(keys.rows).toEqual(await read({ ...asWritten, settings: AMSTERDAM }));
    });
  });
});

describe("given a project with 120,000 traces over 60 days", () => {
  const TRACES = 120_000;
  const ATTRIBUTE_KEYS = 25;
  const FIRST = "2026-07-01 00:00:00";
  /** Small insert blocks, so seeding stays light on the test server other suites share. */
  const INSERT_BLOCK_ROWS = "2000";
  let database: string;

  beforeAll(async () => {
    database = await createDatabase("pass_window_memory");
    await ch.command({
      query:
        `INSERT INTO ${database}.trace_summaries (TenantId, TraceId, Version, Attributes, OccurredAt, CreatedAt, UpdatedAt) ` +
        `SELECT 'tenant-window', lower(hex(cityHash64(number))), '1', ` +
        `CAST(mapFromArrays(arrayMap(i -> concat('metadata.key_', toString(i)), range(${ATTRIBUTE_KEYS})), ` +
        `arrayMap(i -> repeat('v', 40), range(${ATTRIBUTE_KEYS}))) AS Map(String, String)), ` +
        `toDateTime64('${FIRST}', 3) + toIntervalSecond(intDiv(number * 5184000, ${TRACES})), ` +
        `toDateTime64('${FIRST}', 3), toDateTime64('${FIRST}', 3) ` +
        `FROM numbers(${TRACES}) ORDER BY number`,
      clickhouse_settings: {
        max_insert_block_size: INSERT_BLOCK_ROWS,
        min_insert_block_size_rows: INSERT_BLOCK_ROWS,
        max_block_size: INSERT_BLOCK_ROWS,
      },
    });
  }, 240_000);

  afterAll(async () => {
    await ch.command({ query: `DROP DATABASE IF EXISTS ${database}` });
  });

  /** What one query read and held, once the server has written its log line. */
  async function costOf(queryId: string) {
    return vi.waitFor(
      async () => {
        await ch.command({ query: "SYSTEM FLUSH LOGS" });
        const [found] = await read({
          sql:
            "SELECT memory_usage AS memory, read_bytes AS bytes FROM system.query_log " +
            "WHERE query_id = {id:String} AND type = 'QueryFinish'",
          parameters: { id: queryId },
        });
        if (!found) throw new Error(`no query_log entry for ${queryId}`);
        return { memory: Number(found.memory), bytes: Number(found.bytes) };
      },
      { timeout: 10_000, interval: 200 },
    );
  }

  describe("when a count and a key pass read one day", () => {
    /** @scenario "Counting and listing one day of a long history reads that day alone" */
    it.each<[string, LangWatchQLPass]>([
      ["count", COUNT],
      ["keys", KEYS],
    ])("reads less than half of what the statement as written reads for %s", async (name, pass) => {
      const and = "Attributes['langwatch.origin'] IN ('', 'application')";
      const sql = statementOver({ database, and });
      const id = `lwql-window-${name}-${Date.now()}`;

      const { rows } = await runPass({ database, sql, pass, queryId: `${id}-twin` });
      const written = await read({
        ...langWatchQLPassSql({ sql, pass }),
        queryId: `${id}-written`,
      });

      expect(rows.length).toBeGreaterThan(0);
      expect(rows).toEqual(written);
      const twin = await costOf(`${id}-twin`);
      const asWritten = await costOf(`${id}-written`);
      expect(twin.bytes).toBeLessThan(asWritten.bytes / 2);
      expect(twin.memory).toBeLessThan(asWritten.memory / 2);
    });
  });
});
