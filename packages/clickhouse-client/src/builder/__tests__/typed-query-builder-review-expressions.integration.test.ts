/** @vitest-environment node */

/**
 * What ClickHouse 26.8 returns for the expression layer's review fixes, sent as a reader whose
 * row policy reads the tenant setting: an empty OR, bracketed condition operands, a NULL bound
 * value, date membership at either precision, arithmetic constants, Nullable sums and map values.
 * @see specs/clickhouse/typed-query-builder.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from "vitest";

import {
  partsAfterPartitionPruning,
  startTestClickHouseServer,
  type TestClickHouseServer,
} from "../../clickhouse-test-endpoints.ts";
import { TENANT_IDS_SETTING } from "../../identity/tenantSetting.ts";
import { column } from "../expression.ts";
import { fn } from "../functions.ts";
import { clickhouseRead, type ReaderReadStatement } from "../read.ts";
import { tenantScope } from "../scope.ts";
import { defineClickHouseTable } from "../table.ts";

const DATABASE = `review_expressions_${process.pid}`;
const READER = `review_expressions_reader_${process.pid}`;
const READER_PASSWORD = "review-expressions-reader-test-login";
const A = "proj_a";
const POLICY =
  "has(arrayFilter(tenant -> notEmpty(tenant), " +
  `splitByChar(',', getSetting('${TENANT_IDS_SETTING}'))), TenantId)`;
const NOON = Date.UTC(2026, 11, 23, 12, 0, 0);
const DAY = Date.UTC(2026, 11, 23);

/** The row type a built read promises. */
type RowOf<Statement> = Statement extends ReaderReadStatement<infer Row> ? Row : never;

const at = (ms: number) => new Date(ms).toISOString().replace("T", " ").replace("Z", "");
const second = (ms: number) => at(ms).slice(0, 19);

const probes = defineClickHouseTable({
  name: "probe_rows",
  tenantColumn: "TenantId",
  sortKey: ["TenantId", "Id"],
  columns: {
    TenantId: column.string(),
    Id: column.string(),
    A: column.uint8(),
    B: column.uint8(),
    Flag: column.bool(),
    Parent: column.nullable(column.string()),
    Cost: column.nullable(column.float64()),
    At: column.dateTime(),
    At64: column.dateTime64({ precision: 3 }),
    At9: column.dateTime64({ precision: 9 }),
  },
});

/**
 * r1 has no parent, r2 an empty one, r3 a real one; no row has a cost; r1's At9 is 500 ns
 * past noon.
 */
const ROWS = [
  { Id: "r1", A: 1, B: 2, Flag: true, Parent: null, At: second(NOON), At64: at(NOON + 5) },
  { Id: "r2", A: 1, B: 0, Flag: false, Parent: "", At: second(NOON + 1000), At64: at(NOON) },
  { Id: "r3", A: 0, B: 0, Flag: true, Parent: "p", At: second(NOON + 2000), At64: at(NOON) },
].map((row) => ({
  TenantId: A,
  Cost: null,
  At9: row.Id === "r1" ? `${at(NOON)}000500` : `${at(NOON)}000000`,
  ...row,
}));

let server: TestClickHouseServer | undefined;
let admin: ClickHouseClient;
let reader: ClickHouseClient;

type Sendable = {
  sql: string;
  params: Readonly<Record<string, unknown>>;
  settings: Readonly<Record<string, unknown>>;
};

async function rowsOf(statement: Sendable): Promise<Record<string, unknown>[]> {
  const result = await reader.query({
    query: statement.sql,
    query_params: { ...statement.params },
    clickhouse_settings: statement.settings as Record<string, string | number>,
    format: "JSONEachRow",
  });
  return result.json<Record<string, unknown>>();
}

const idsOf = async (statement: Sendable) =>
  (await rowsOf(statement)).map((row) => String(row.Id)).toSorted();

/** One row a month, partitioned by month: a pruned date membership reads one part of two. */
const datedRows = defineClickHouseTable({
  name: "dated_rows",
  tenantColumn: "TenantId",
  sortKey: ["TenantId", "At64"],
  columns: { TenantId: column.string(), At64: column.dateTime64({ precision: 3 }) },
});
const MONTH_BEFORE = Date.UTC(2026, 10, 23, 12, 0, 0);
/** Past DateTime64(9)'s last instant (2262-04-11), still inside DateTime64(3)'s range. */
const FAR = Date.UTC(2290, 0, 1);

const datedRead = () =>
  clickhouseRead({ scope: tenantScope.single({ tenantId: A }) })
    .from(datedRows)
    .select({ At64: datedRows.At64 });

const read = () =>
  clickhouseRead({ scope: tenantScope.single({ tenantId: A }) })
    .from(probes)
    .select({ Id: probes.Id });

describe("given the expression layer's reads sent as a reader on ClickHouse 26.8", () => {
  beforeAll(async () => {
    server = await startTestClickHouseServer({
      name: "review-expressions",
      environment: process.env,
    });
    const { url, settings } = server;
    admin = createClient({
      url,
      username: server.username,
      password: server.password,
      clickhouse_settings: settings,
    });
    for (const query of [
      `CREATE DATABASE IF NOT EXISTS ${DATABASE}`,
      `CREATE TABLE ${DATABASE}.probe_rows (TenantId String, Id String, A UInt8, B UInt8,
         Flag Bool, Parent Nullable(String), Cost Nullable(Float64), At DateTime('UTC'),
         At64 DateTime64(3, 'UTC'), At9 DateTime64(9, 'UTC')) ENGINE = MergeTree ORDER BY (TenantId, Id)`,
      `CREATE USER ${READER} IDENTIFIED WITH plaintext_password BY '${READER_PASSWORD}'`,
      `CREATE SETTINGS PROFILE ${READER}_profile SETTINGS ${TENANT_IDS_SETTING} = '' TO ${READER}`,
      `GRANT SELECT ON ${DATABASE}.* TO ${READER}`,
      `CREATE ROW POLICY ${READER}_probes ON ${DATABASE}.probe_rows USING ${POLICY} TO ${READER}`,
    ]) {
      await admin.command({ query });
    }
    await admin.insert({ table: `${DATABASE}.probe_rows`, values: ROWS, format: "JSONEachRow" });
    await admin.command({
      query: `CREATE TABLE ${DATABASE}.dated_rows (TenantId String, At64 DateTime64(3, 'UTC'))
        ENGINE = MergeTree PARTITION BY toYYYYMM(At64) ORDER BY (TenantId, At64)`,
    });
    await admin.command({
      query: `CREATE ROW POLICY ${READER}_dated ON ${DATABASE}.dated_rows USING ${POLICY} TO ${READER}`,
    });
    await admin.insert({
      table: `${DATABASE}.dated_rows`,
      values: [NOON, MONTH_BEFORE, FAR].map((ms) => ({ TenantId: A, At64: at(ms) })),
      format: "JSONEachRow",
    });
    reader = createClient({
      url,
      username: READER,
      password: READER_PASSWORD,
      database: DATABASE,
      clickhouse_settings: settings,
    });
  }, 300_000);

  afterAll(async () => {
    await reader?.close();
    await admin?.close();
    await server?.release({ databases: [DATABASE], users: [READER] });
  }, 60_000);

  describe("when an OR of an empty list of alternatives filters the read", () => {
    it("returns no row", async () => {
      const ids: string[] = [];
      const built = read()
        .where(({ or, eq }) => or(...ids.map((id) => eq(probes.Id, id))))
        .build();
      expect(await idsOf(built)).toEqual([]);
    });
  });

  describe("when a condition is compared with a condition", () => {
    it("compares the two truth values, not a chain read left to right", async () => {
      const built = read()
        .where(({ eq }) => eq(eq(probes.A, 1), eq(probes.B, 2)))
        .build();
      expect(await idsOf(built)).toEqual(["r1", "r3"]);
    });

    it("compares a column with a NULL test, not a NULL test of the comparison", async () => {
      const built = read()
        .where(({ eq, isNull }) => eq(probes.Flag, isNull(probes.Parent)))
        .build();
      expect(await idsOf(built)).toEqual(["r1", "r2"]);
    });
  });

  describe("when a NULL is bound with a column's non-null parameter type", () => {
    it("reads it as an empty String, so it tests for '' and not for NULL", async () => {
      const raw: Sendable = {
        sql: "SELECT Id FROM probe_rows WHERE TenantId = {tenantId:String} AND Parent = {p:String}",
        params: { tenantId: A, p: null },
        settings: { [TENANT_IDS_SETTING]: A },
      };
      expect(await idsOf(raw)).toEqual(["r2"]);
    });

    it("refuses it as a Float64 parameter", async () => {
      const raw: Sendable = {
        sql: "SELECT Id FROM probe_rows WHERE TenantId = {tenantId:String} AND Cost = {c:Float64}",
        params: { tenantId: A, c: null },
        settings: { [TENANT_IDS_SETTING]: A },
      };
      await expect(idsOf(raw)).rejects.toThrow(/cannot be parsed as Float64/);
    });
  });

  describe("when a date tests membership in epoch milliseconds", () => {
    it("matches a DateTime column", async () => {
      const built = read()
        .where(({ oneOf }) => oneOf(probes.At, [NOON, NOON + 2000]))
        .build();
      expect(await idsOf(built)).toEqual(["r1", "r3"]);
    });

    it("matches a DateTime64 column rounded to its day", async () => {
      const built = read()
        .where(({ oneOf }) => oneOf(fn.toStartOfDay(probes.At64), [DAY]))
        .build();
      expect(await idsOf(built)).toEqual(["r1", "r2", "r3"]);
    });

    /** @scenario "A date's membership and equality agree below the millisecond" */
    it("agrees with eq on a DateTime64(9) value past the millisecond", async () => {
      const listed = read()
        .where(({ oneOf }) => oneOf(probes.At9, [NOON]))
        .build();
      const equal = read()
        .where(({ eq }) => eq(probes.At9, NOON))
        .build();
      expect(await idsOf(listed)).toEqual(["r2", "r3"]);
      expect(await idsOf(equal)).toEqual(["r2", "r3"]);
    });

    /** @scenario "A date's membership keeps partition pruning" */
    it("reads only the partition holding the listed dates", async () => {
      const built = clickhouseRead({ scope: tenantScope.single({ tenantId: A }) })
        .from(datedRows)
        .select({ At64: datedRows.At64 })
        .where(({ oneOf }) => oneOf(datedRows.At64, [NOON]))
        .build();
      const query = async (sql: string, params?: Record<string, unknown>) => {
        const result = await reader.query({
          query: sql,
          query_params: params,
          clickhouse_settings: built.settings as Record<string, string | number>,
          format: "JSONEachRow",
        });
        return result.json();
      };
      const request = { sql: built.sql, params: { ...built.params } };
      expect(await partsAfterPartitionPruning({ query, request })).toBe(1);
      expect(await query(built.sql, request.params)).toHaveLength(1);
    });

    /** @scenario "A date's membership and equality agree below the millisecond" */
    it("matches a DateTime64(3) date past the nanosecond range, as eq does", async () => {
      const listed = datedRead()
        .where(({ oneOf }) => oneOf(datedRows.At64, [FAR]))
        .build();
      const equal = datedRead()
        .where(({ eq }) => eq(datedRows.At64, FAR))
        .build();
      expect(await rowsOf(listed)).toHaveLength(1);
      expect(await rowsOf(equal)).toHaveLength(1);
    });

    it("still matches a DateTime64 column to the millisecond", async () => {
      const built = read()
        .where(({ oneOf }) => oneOf(probes.At64, [NOON + 5]))
        .build();
      expect(await idsOf(built)).toEqual(["r1"]);
    });
  });

  describe("when arithmetic takes a plain number", () => {
    it("multiplies a count by a fraction and subtracts one from a UInt8", async () => {
      const built = clickhouseRead({ scope: tenantScope.single({ tenantId: A }) })
        .from(probes)
        .select({ Id: probes.Id, half: fn.multiply(fn.count(), 0.5), less: fn.plus(probes.A, -1) })
        .where(({ eq }) => eq(probes.Id, "r3"))
        .groupBy(probes.Id, probes.A)
        .build();
      const [row] = await rowsOf(built);
      expect(Number(row?.half)).toBe(0.5);
      expect(Number(row?.less)).toBe(-1);
    });
  });

  describe("when a Nullable column holds only NULLs", () => {
    it("sums to null, as the sum's type now says", async () => {
      const built = clickhouseRead({ scope: tenantScope.single({ tenantId: A }) })
        .from(probes)
        .select({ total: fn.sum(probes.Cost) })
        .build();
      expect(await rowsOf(built)).toEqual([{ total: null }]);
    });
  });

  describe("when a map literal is compared with an object", () => {
    it("binds the object as a Map and matches the row", async () => {
      const built = read()
        .where(({ eq }) => eq(fn.map(["k", probes.Id]), { k: "r2" }))
        .build();
      expect(await idsOf(built)).toEqual(["r2"]);
    });
  });

  describe("when a read selects raw dates, a day start and an epoch conversion", () => {
    /** @scenario "A selected date comes back as text on 26.8" */
    it("returns each date as the text its row type says", async () => {
      const built = clickhouseRead({ scope: tenantScope.single({ tenantId: A }) })
        .from(probes)
        .select({
          At: probes.At,
          At64: probes.At64,
          Day: fn.toStartOfDay(probes.At64, { timeZone: "UTC" }),
          Ms: fn.toUnixTimestamp64Milli(probes.At64),
        })
        .where(({ eq }) => eq(probes.Id, "r1"))
        .build();
      expectTypeOf<RowOf<typeof built>>().toEqualTypeOf<{
        At: string;
        At64: string;
        Day: string;
        Ms: number;
      }>();

      const [row] = await rowsOf(built);

      expect(row).toMatchObject({ At: second(NOON), At64: at(NOON + 5), Day: second(DAY) });
      expect(Number(row?.Ms)).toBe(NOON + 5);
    });
  });
});
