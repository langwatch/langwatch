/** @vitest-environment node */

/**
 * One organization copied back to shared, which holds another organization's rows and the rows
 * the moved one left there. Two migrated databases on one native server play the two servers.
 * Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { OrganizationCopyRefusedError } from "../organization-copy.errors.ts";
import { bytesOf } from "../organization-copy.fit.ts";
import { ServerMemoryGate } from "../organization-copy.memory.ts";
import { rowsOf } from "../organization-copy.replicas.ts";
import type { CopyWindow, OrganizationCopyReport } from "../organization-copy.report.ts";
import { ClickHouseOrganizationCopy } from "../organization-copy.ts";
import { startMigratedTestClickHouses } from "../testing/migrated-test-clickhouse.ts";
import { nativeAddressOf } from "./support/native-address.ts";

const enabled = Boolean(process.env.LANGWATCH_TEST_CLICKHOUSE_URL ?? process.env.CI);
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
/** ACME moved to its own server and comes back. */
const ACME = ["org_acme", "project_a", "project_b"];
/** Globex never moved: its rows on shared must never change. */
const GLOBEX = ["org_globex", "project_globex"];

function serverUrlOf(url: string): URL {
  const server = new URL(url);
  server.pathname = "/";
  return server;
}

async function rows({ client, sql }: { client: ClickHouseClient; sql: string }): Promise<number> {
  const result = await client.query({ query: sql, format: "JSONEachRow" });
  const [row] = await result.json<{ n: string | number }>();
  return Number(row?.n ?? 0);
}

function tableReport({ report, table }: { report: OrganizationCopyReport; table: string }) {
  const found = report.tables.find((entry) => entry.plan.table === table);
  if (found === undefined) throw new Error(`No report for ${table}`);
  return found;
}

type FailureMode = "unsent" | "lost" | "refused" | "partial";

/**
 * A client failing the first statement that `fails` matches: before sending it (`unsent`), after
 * the server ran it, as a lost response would (`lost`), on the server before it starts, under the
 * same query id (`refused`), or while processing after one block of it committed (`partial`).
 */
function failingOn({
  client,
  fails,
  how = "unsent",
}: {
  client: ClickHouseClient;
  fails: (query: string) => boolean;
  how?: FailureMode;
}): ClickHouseClient {
  let failed = false;
  const command = async (params: Parameters<ClickHouseClient["command"]>[0]) => {
    if (failed || !fails(params.query)) return client.command(params);
    failed = true;
    if (how === "lost") await client.command(params);
    if (how === "refused") {
      await client
        .command({ ...params, query: "SELECT * FROM _org_copy_no_such_table", query_params: {} })
        .catch(() => undefined);
    }
    if (how === "partial") {
      // One block of the insert lands, then the insert fails while processing, under its own id.
      const { query_id: _id, ...rest } = params;
      await client.command({ ...rest, query: `${params.query} LIMIT 1` });
      await client
        .command({
          ...params,
          query: "SELECT throwIf(number = 0) FROM numbers(1)",
          query_params: {},
        })
        .catch(() => undefined);
    }
    throw new Error("injected failure");
  };
  return new Proxy(client, {
    get(target, property) {
      if (property === "command") return command;
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

describe.skipIf(!enabled)("ClickHouseOrganizationCopy back to shared", () => {
  let admin: ClickHouseClient;
  let own: ClickHouseClient;
  let shared: ClickHouseClient;
  let ownDatabase = "";
  let sharedDatabase = "";
  let sharedUrl = "";
  let nativeAddress = "";
  let password = "";
  let user = "";

  /** Shared takes none of ACME's writes until the route flips back. */
  const copyBack = ({
    window = {},
    flipped = false,
    replaceExisting = false,
    address = nativeAddress,
    target = shared,
    excluded = [],
    targetCluster,
    memory,
    minFreeDiskPercent,
  }: {
    window?: CopyWindow;
    flipped?: boolean;
    replaceExisting?: boolean;
    address?: string;
    target?: ClickHouseClient;
    excluded?: readonly string[];
    targetCluster?: string;
    memory?: ServerMemoryGate;
    minFreeDiskPercent?: number;
  } = {}) =>
    ClickHouseOrganizationCopy.create({
      source: own,
      target,
      sourceDatabase: ownDatabase,
      targetDatabase: sharedDatabase,
      access: { address, secure: false, user, password },
      tenantIds: ACME,
      window,
      excluded,
      targetTakesWrites: flipped,
      replaceExisting,
      refuseExistingRows: true,
      targetMigrated: true,
      targetCluster,
      memory,
      minFreeDiskPercent,
    });

  const insertSummary = ({
    into,
    tenant,
    trace,
    minutesAgo,
  }: {
    into: ClickHouseClient;
    tenant: string;
    trace: string;
    minutesAgo: number;
  }) =>
    into.command({
      query: `INSERT INTO trace_summaries (TenantId, TraceId, OccurredAt, CreatedAt, UpdatedAt) SELECT '${tenant}', '${trace}', at, at, at FROM (SELECT now64(3) - toIntervalMinute(${minutesAgo}) AS at)`,
    });

  const insertRollup = ({
    into,
    tenant,
    spans,
  }: {
    into: ClickHouseClient;
    tenant: string;
    spans: number;
  }) =>
    into.command({
      query: `INSERT INTO trace_analytics_rollup (TenantId, BucketStart, Model, SpanType, SpanCount) SELECT '${tenant}', toStartOfHour(now64(3)), 'gpt', 'llm', ${spans}`,
    });

  const acmeTraces = async () => {
    const result = await shared.query({
      query: `SELECT TraceId FROM trace_summaries FINAL WHERE TenantId IN ('${ACME.join("','")}') ORDER BY TraceId`,
      format: "JSONEachRow",
    });
    return (await result.json<{ TraceId: string }>()).map((row) => row.TraceId);
  };

  const acmeSpans = () =>
    rows({
      client: shared,
      sql: `SELECT sum(SpanCount) AS n FROM trace_analytics_rollup FINAL WHERE TenantId IN ('${ACME.join("','")}')`,
    });

  /**
   * Every table with a tenant column on shared: Globex's row count and a hash of its rows, as
   * stored, so a delete or insert that strays outside ACME's tenants shows.
   */
  const globexOnShared = async (): Promise<Record<string, string>> => {
    const tables = await shared.query({
      query:
        "SELECT table, name FROM system.columns WHERE database = {database:String} AND name IN ('TenantId', 'project_id') AND table NOT LIKE '\\_%' AND table IN (SELECT name FROM system.tables WHERE database = {database:String} AND engine LIKE '%MergeTree')",
      query_params: { database: sharedDatabase },
      format: "JSONEachRow",
    });
    const snapshot: Record<string, string> = {};
    for (const { table, name } of await tables.json<{ table: string; name: string }>()) {
      const result = await shared.query({
        query: `SELECT toString(count()) || ':' || toString(groupBitXor(sipHash64(formatRow('TabSeparated', *)))) AS state FROM \`${table}\` WHERE \`${name}\` IN {tenants:Array(String)}`,
        query_params: { tenants: GLOBEX },
        format: "JSONEachRow",
      });
      const [row] = await result.json<{ state: string }>();
      snapshot[table] = row?.state ?? "";
    }
    return snapshot;
  };

  let globexBefore: Record<string, string> = {};

  const sharedFailingOn = (fails: (query: string) => boolean, how?: FailureMode) =>
    failingOn({ client: shared, fails, how });

  /**
   * Shared with one more row in what `system.projections` answers. ClickHouse 26.8 adds a real one
   * only where a table's default settings fit the server's pool, and a test server's is smaller.
   */
  const withProjectionOn = (table: string): ClickHouseClient => {
    const found = `(SELECT database, table FROM system.projections UNION ALL SELECT '${sharedDatabase}', '${table}')`;
    const query: ClickHouseClient["query"] = (params) =>
      shared.query({ ...params, query: params.query.replace("system.projections", found) });
    return new Proxy(shared, {
      get: (client, property) => {
        if (property === "query") return query;
        const value: unknown = Reflect.get(client, property);
        return typeof value === "function" ? value.bind(client) : value;
      },
    });
  };

  /** ACME's base and catch-up tables on shared, by name. */
  const acmeCopyTables = async () => {
    const result = await shared.query({
      query:
        "SELECT name FROM system.tables WHERE database = {database:String} AND name LIKE '\\_org\\_copy\\_%' ORDER BY name",
      query_params: { database: sharedDatabase },
      format: "JSONEachRow",
    });
    return (await result.json<{ name: string }>()).map((row) => row.name);
  };

  beforeAll(async () => {
    const environment = process.env;
    // One server: shared reads ACME's database by remote() on its own native port.
    const [ownEndpoint, sharedEndpoint] = await startMigratedTestClickHouses({
      suite: "organization-copy-back",
      names: [`own_${RUN}`, `shared_${RUN}`],
      environment,
    });
    if (!ownEndpoint || !sharedEndpoint) throw new Error("No migrated test databases");
    ownDatabase = ownEndpoint.database;
    sharedDatabase = sharedEndpoint.database;
    sharedUrl = sharedEndpoint.url;
    const server = serverUrlOf(ownEndpoint.url);
    user = decodeURIComponent(server.username) || "default";
    password = decodeURIComponent(server.password);
    admin = createClient({ url: server.toString() });
    nativeAddress = await nativeAddressOf(admin);
    own = createClient({ url: ownEndpoint.url });
    shared = createClient({ url: sharedEndpoint.url });

    // Shared: Globex's rows, and what ACME left behind when it moved. ACME deleted t_gone since.
    await insertSummary({ into: shared, tenant: "project_globex", trace: "g1", minutesAgo: 300 });
    await insertSummary({ into: shared, tenant: "org_globex", trace: "g2", minutesAgo: 290 });
    await insertRollup({ into: shared, tenant: "project_globex", spans: 9 });
    await insertSummary({ into: shared, tenant: "project_a", trace: "t1", minutesAgo: 280 });
    await insertSummary({ into: shared, tenant: "project_a", trace: "t_gone", minutesAgo: 280 });
    await insertRollup({ into: shared, tenant: "project_a", spans: 1 });

    // ACME's own server: what it holds now, and a row of another organization it serves.
    await insertSummary({ into: own, tenant: "project_a", trace: "t1", minutesAgo: 200 });
    await insertSummary({ into: own, tenant: "project_a", trace: "t2", minutesAgo: 120 });
    await insertSummary({ into: own, tenant: "project_b", trace: "t3", minutesAgo: 60 });
    await insertSummary({ into: own, tenant: "project_stranger", trace: "s1", minutesAgo: 60 });
    await insertRollup({ into: own, tenant: "project_a", spans: 5 });
    await insertRollup({ into: own, tenant: "project_b", spans: 2 });
    await insertRollup({ into: own, tenant: "project_stranger", spans: 100 });

    globexBefore = await globexOnShared();
  });

  afterAll(async () => {
    if (admin === undefined) return;
    for (const database of [ownDatabase, sharedDatabase]) {
      if (database !== "")
        await admin.command({ query: `DROP DATABASE IF EXISTS ${database} SYNC` });
    }
    await Promise.allSettled([admin.close(), own.close(), shared.close()]);
  });

  describe("given shared still holds the rows ACME left there when it moved", () => {
    /** @scenario "A copy back refuses the organization's old rows on shared unless told to replace them" */
    it("refuses the full copy back, naming --replace-existing, and writes nothing", async () => {
      const planned = await copyBack().plan();
      const error = await copyBack()
        .copy()
        .catch((caught: unknown) => caught);

      expect(tableReport({ report: planned, table: "trace_summaries" })).toMatchObject({
        verdict: "refused",
        sourceRows: 3,
        targetRowsBefore: 2,
      });
      expect(tableReport({ report: planned, table: "trace_summaries" }).note).toContain(
        "--replace-existing",
      );
      expect(error).toBeInstanceOf(OrganizationCopyRefusedError);
      expect(await acmeTraces()).toEqual(["t1", "t_gone"]);
      // The snapshot covers Globex's rows, its view-filled index and its rollup.
      expect(globexBefore).toMatchObject({
        trace_summaries: expect.stringMatching(/^2:/),
        trace_summaries_id_index: expect.stringMatching(/^2:/),
        trace_analytics_rollup: expect.stringMatching(/^1:/),
      });
      expect(await globexOnShared()).toEqual(globexBefore);
    });

    /** @scenario "A copy back refuses the organization's old rows on shared unless told to replace them" */
    it("refuses to replace with a window, or on a shared server that takes the organization's writes", () => {
      expect(() =>
        copyBack({ replaceExisting: true, window: { since: "2026-12-18T10:00:00Z" } }),
      ).toThrow(/takes no --since or --until/);
      expect(() => copyBack({ replaceExisting: true, flipped: true })).toThrow(/would drop them/);
    });

    /** @scenario "Excluding a view's target while its source is copied is refused" */
    it("refuses --exclude of a view's target whose source is copied, deleting nothing", async () => {
      const error = await copyBack({
        replaceExisting: true,
        excluded: ["trace_summaries_id_index"],
      })
        .copy()
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(OrganizationCopyRefusedError);
      expect(error instanceof Error ? error.message : "").toContain(
        "trace_summaries_id_index: excluded by --exclude, but trace_summaries_id_index_mv fills it from trace_summaries",
      );
      expect(await acmeTraces()).toEqual(["t1", "t_gone"]);
      expect(
        await rows({
          client: shared,
          sql: `SELECT count() AS n FROM trace_summaries_id_index WHERE TenantId IN ('${ACME.join("','")}')`,
        }),
      ).toBe(2);
      expect(await globexOnShared()).toEqual(globexBefore);
    });

    /** @scenario "A copy back that cannot reach the organization's server deletes nothing" */
    it("fails before deleting a row when shared cannot reach the organization's server", async () => {
      const error = await copyBack({ replaceExisting: true, address: "localhost:1" })
        .copy()
        .catch((caught: unknown) => caught);

      expect(error instanceof Error ? error.message : "").toMatch(/^Copying \w+ failed/);
      expect(await acmeTraces()).toEqual(["t1", "t_gone"]);
      expect(await acmeSpans()).toBe(1);
    });

    /**
     * @scenario "A full copy back with --replace-existing leaves shared holding exactly the organization's server's rows"
     * @scenario "Every write to shared is scoped to the organization's tenant ids"
     */
    it("replaces ACME's rows with its server's, leaving every row of Globex as it was", async () => {
      const report = await copyBack({ replaceExisting: true }).copy();

      expect(tableReport({ report, table: "trace_summaries" })).toMatchObject({
        verdict: "match",
        sourceRows: 3,
        targetRowsBefore: 2,
        targetRowsAfter: 3,
      });
      expect(tableReport({ report, table: "trace_summaries_id_index" })).toMatchObject({
        verdict: "match",
        targetRowsAfter: 3,
      });
      // The trace ACME deleted on its own server does not come back.
      expect(await acmeTraces()).toEqual(["t1", "t2", "t3"]);
      expect(await acmeSpans()).toBe(7);
      expect(
        await rows({
          client: shared,
          sql: "SELECT count() AS n FROM trace_summaries WHERE TenantId = 'project_stranger'",
        }),
      ).toBe(0);
      expect(await globexOnShared()).toEqual(globexBefore);
    });
  });

  describe("given shared holds the organization's old rows in large parts of 20 weeks", () => {
    /** Wide parts, as every part of some size is: each column is read and written on its own. */
    beforeAll(async () => {
      await shared.command({
        query: "ALTER TABLE trace_summaries MODIFY SETTING min_bytes_for_wide_part = 0",
      });
      for (const tenant of ["project_a", "project_globex"]) {
        await shared.command({
          query: `INSERT INTO trace_summaries (TenantId, TraceId, OccurredAt, CreatedAt, UpdatedAt) SELECT '${tenant}', concat('old', toString(number)), at, at, at FROM (SELECT number, now64(3) - toIntervalWeek(number) AS at FROM numbers(20))`,
          // One part at a time: 20 with every column open take a test server's memory.
          clickhouse_settings: {
            max_threads: 1,
            max_block_size: "1",
            min_insert_block_size_rows: "1",
            min_insert_block_size_bytes: "1",
          },
        });
      }
      globexBefore = await globexOnShared();
    });

    /** @scenario "A copy waits while a server has little memory left" */
    it("stops and deletes no row where the server stays above its part", async () => {
      const said: string[] = [];
      const memory = ServerMemoryGate.create({
        servers: [{ client: shared }],
        maxPercent: 1,
        say: (line) => said.push(line),
        waitAtMostMs: 50,
        pollMs: 20,
      });

      await expect(copyBack({ replaceExisting: true, memory }).copy()).rejects.toThrow(
        /uses \d+ of \d+ MiB\. --max-server-memory-percent/,
      );
      expect(said).toHaveLength(1);
      expect(await acmeTraces()).toContain("old19");
    });

    /** @scenario "A copy that does not fit beside the old rows is refused" */
    it("stops and deletes no row where the disk would be left with too little space", async () => {
      await expect(
        copyBack({ replaceExisting: true, minFreeDiskPercent: 100 }).copy(),
      ).rejects.toThrow(/needs 0\.0 GiB and must leave 100% free, and .+ has [\d.]+ of [\d.]+ GiB/);
      expect(await acmeTraces()).toContain("old19");
    });

    /** @scenario "A copy that does not fit beside the old rows is refused" */
    it("counts the part of each table that is the organization's", async () => {
      const [stored] = await rowsOf<{ bytes: number; rows: number }>({
        client: own,
        query: `SELECT toFloat64(sum(bytes_on_disk)) AS bytes, toFloat64(sum(rows)) AS rows
          FROM system.parts WHERE database = currentDatabase() AND active AND table = 'trace_summaries'`,
        params: {},
      });
      const { bytes, rows: count } = stored ?? { bytes: 0, rows: 0 };
      const rowsByTable = new Map([["trace_summaries", count / 2]]);

      const needed = await bytesOf({ client: own, database: ownDatabase, rowsByTable });

      expect(bytes).toBeGreaterThan(0);
      expect(needed).toBeCloseTo(bytes / 2);
    });

    /** @scenario "A target table with a projection is refused before any row is deleted" */
    it("stops and deletes no row where a table has a projection", async () => {
      await expect(
        copyBack({ replaceExisting: true, target: withProjectionOn("stored_spans") }).copy(),
      ).rejects.toThrow("the target has a projection on stored_spans");
      expect(await acmeTraces()).toContain("old19");
    });

    /** @scenario "Deleting the old rows takes little of the shared server's memory" */
    it("takes little memory for each part it deletes from", async () => {
      const memory = ServerMemoryGate.create({
        servers: [{ client: own }, { client: shared }],
        maxPercent: 100,
        say: () => undefined,
      });

      await copyBack({ replaceExisting: true, memory, minFreeDiskPercent: 1 }).copy();

      expect(await acmeTraces()).toEqual(["t1", "t2", "t3"]);
      expect(await globexOnShared()).toEqual(globexBefore);
      await admin.command({ query: "SYSTEM FLUSH LOGS" });
      const ofParts = (what: string) =>
        rows({
          client: admin,
          sql: `SELECT ${what} AS n FROM system.part_log WHERE database = '${sharedDatabase}' AND table = 'trace_summaries' AND event_type = 'MutatePart' AND part_type = 'Wide' AND event_date >= yesterday()`,
        });
      expect(await ofParts("count()")).toBeGreaterThanOrEqual(20);
      expect(await ofParts("max(peak_memory_usage)")).toBeLessThan(16 * 1024 * 1024);
    });
  });

  describe("given shared drops an insert equal to a recent one", () => {
    /** @scenario "A copy that runs again writes the rows it has just deleted" */
    it("holds ACME's rows after the same full copy back runs again", async () => {
      // The window a Replicated table always has, and what our image pins in its profile.
      await shared.command({
        query:
          "ALTER TABLE trace_analytics_rollup MODIFY SETTING non_replicated_deduplication_window = 100",
      });
      const pinned = createClient({
        url: sharedUrl,
        clickhouse_settings: {
          compatibility: "25.10",
          deduplicate_insert: "backward_compatible_choice",
        },
      });

      await copyBack({ replaceExisting: true, target: pinned }).copy();
      await copyBack({ replaceExisting: true, target: pinned }).copy();
      await pinned.close();

      expect(await acmeSpans()).toBe(7);
      expect(await globexOnShared()).toEqual(globexBefore);
    });
  });

  describe("given ACME kept writing to its own server after the full copy back", () => {
    /** @scenario "A delta copy back before the flip takes new rows and replaces the rollups on shared" */
    it("takes the new rows and replaces ACME's rollup rows on shared, as often as it runs", async () => {
      await insertSummary({ into: own, tenant: "project_a", trace: "t4", minutesAgo: 0 });
      await insertRollup({ into: own, tenant: "project_a", spans: 3 });
      const since = new Date(Date.now() - 5 * 60 * 1000).toISOString();

      const first = await copyBack({ window: { since } }).copy();
      const second = await copyBack({ window: { since } }).copy();

      expect(tableReport({ report: first, table: "trace_analytics_rollup" }).plan).toMatchObject({
        action: "copy",
        replace: true,
      });
      expect(tableReport({ report: second, table: "trace_summaries" }).verdict).toBe("match");
      expect(await acmeTraces()).toEqual(["t1", "t2", "t3", "t4"]);
      expect(await acmeSpans()).toBe(10);
      expect(await globexOnShared()).toEqual(globexBefore);
    });
  });

  describe("given the route flipped back and shared took ACME's writes of its own", () => {
    /** @scenario "A catch-up that fails while reading the organization's server changes nothing" */
    it("leaves shared and the base as they were when the read fails, so a retry adds the rows once", async () => {
      // Late writes to ACME's server before every worker flipped, then shared's own writes.
      await insertSummary({ into: own, tenant: "project_b", trace: "t5", minutesAgo: 0 });
      await insertRollup({ into: own, tenant: "project_b", spans: 2 });
      await insertRollup({ into: shared, tenant: "project_a", spans: 11 });
      const since = new Date(Date.now() - 5 * 60 * 1000).toISOString();
      const target = sharedFailingOn(
        (query) => query.includes("_org_copy_pending_") && query.includes("remote("),
      );

      const failed = await copyBack({ window: { since }, flipped: true, target })
        .copy()
        .catch((caught: unknown) => caught);

      expect(failed).toBeInstanceOf(Error);
      // 10 before the flip and 11 shared wrote after it: nothing subtracted, nothing added.
      expect(await acmeSpans()).toBe(21);
      expect((await acmeCopyTables()).some((name) => name.endsWith("trace_analytics_rollup"))).toBe(
        true,
      );
    });

    /** @scenario "A copy back after the flip catches shared up from the base the last delta left" */
    it("adds what ACME's server gained before the flip to shared, once, keeping shared's own rows", async () => {
      const since = new Date(Date.now() - 5 * 60 * 1000).toISOString();

      const report = await copyBack({ window: { since }, flipped: true }).copy();
      const again = await copyBack({ window: { since }, flipped: true }).copy();

      expect(tableReport({ report, table: "trace_analytics_rollup" }).plan).toMatchObject({
        catchUp: { kind: "negate-sums" },
      });
      // 10 before the flip, 2 late on ACME's server, 11 shared wrote after the flip.
      expect(await acmeSpans()).toBe(23);
      expect(await acmeTraces()).toEqual(["t1", "t2", "t3", "t4", "t5"]);
      // A second run skips what the first caught up instead of adding it again.
      expect(tableReport({ report: again, table: "trace_analytics_rollup" })).toMatchObject({
        verdict: "skipped",
        note: "caught up by an earlier run since the last staged delta",
      });
      expect(await acmeSpans()).toBe(23);
      expect(await globexOnShared()).toEqual(globexBefore);
    });
  });

  describe("given a catch-up whose insert into shared stopped", () => {
    const applyInsert = (query: string) =>
      query.startsWith(`INSERT INTO \`${sharedDatabase}\`.\`trace_analytics_rollup\``) &&
      query.includes("_org_copy_pending_");

    /** A new cycle: a delta before another flip leaves a fresh base, then ACME's server gains 4. */
    const nextCycle = async () => {
      const since = new Date(Date.now() - 5 * 60 * 1000).toISOString();
      await copyBack({ window: { since } }).copy();
      const before = await acmeSpans();
      await insertRollup({ into: own, tenant: "project_a", spans: 4 });
      return { since, before };
    };

    /**
     * @scenario "A catch-up that stopped while adding its rows resumes from the query log"
     * @scenario "On a Replicated shared database the copy's helper tables replicate"
     */
    it("marks the table done when the query log of every replica shows the insert finished, adding nothing again", async () => {
      const { since, before } = await nextCycle();
      const target = sharedFailingOn(applyInsert, "lost");

      const stopped = await copyBack({ window: { since }, flipped: true, target })
        .copy()
        .catch((caught: unknown) => caught);
      // The box's one-node cluster: the query log is read through clusterAllReplicas().
      const retried = await copyBack({
        window: { since },
        flipped: true,
        targetCluster: "default",
      }).copy();

      expect(stopped).toBeInstanceOf(Error);
      expect(tableReport({ report: retried, table: "trace_analytics_rollup" }).verdict).toBe(
        "skipped",
      );
      expect(await acmeSpans()).toBe(before + 4);
    });

    /** @scenario "A catch-up that stopped while adding its rows is refused, never repeated" */
    it("refuses the next run when the insert failed after a block committed, adding nothing twice", async () => {
      const { since, before } = await nextCycle();
      const target = sharedFailingOn(applyInsert, "partial");

      const stopped = await copyBack({ window: { since }, flipped: true, target })
        .copy()
        .catch((caught: unknown) => caught);
      const afterFailure = await acmeSpans();
      const retried = await copyBack({ window: { since }, flipped: true })
        .copy()
        .catch((caught: unknown) => caught);

      expect(stopped).toBeInstanceOf(Error);
      // The first one-row block reached shared before the insert failed.
      expect(afterFailure).not.toBe(before);
      expect(retried).toBeInstanceOf(OrganizationCopyRefusedError);
      expect(retried instanceof Error ? retried.message : "").toContain(
        "trace_analytics_rollup: an earlier catch-up stopped while adding its rows",
      );
      expect(await acmeSpans()).toBe(afterFailure);
      // Put the table back as its base by hand, as the refusal says, for the cycles that follow.
      await shared.command({
        query: `DROP TABLE IF EXISTS \`${sharedDatabase}\`.\`${(await acmeCopyTables()).find((name) => name.startsWith("_org_copy_applying_")) ?? "_none"}\` SYNC`,
      });
    });

    /** @scenario "A catch-up that stopped while adding its rows resumes from the query log" */
    it("catches up again from the base when the insert failed before it started", async () => {
      const { since, before } = await nextCycle();
      const target = sharedFailingOn(applyInsert, "refused");

      const stopped = await copyBack({ window: { since }, flipped: true, target })
        .copy()
        .catch((caught: unknown) => caught);
      const retried = await copyBack({ window: { since }, flipped: true }).copy();

      expect(stopped).toBeInstanceOf(Error);
      expect(tableReport({ report: retried, table: "trace_analytics_rollup" }).plan).toMatchObject({
        catchUp: { kind: "negate-sums" },
      });
      expect(await acmeSpans()).toBe(before + 4);
    });
  });

  describe("given a catch-up that stopped while adding its rows to shared", () => {
    /** @scenario "A catch-up that stopped while adding its rows is refused, never repeated" */
    it("refuses the next run when the query log has no answer, naming the table to check", async () => {
      // A new cycle: a delta before a second flip leaves a fresh base.
      const since = new Date(Date.now() - 5 * 60 * 1000).toISOString();
      await copyBack({ window: { since } }).copy();
      const before = await acmeSpans();
      const target = sharedFailingOn(
        (query) =>
          query.startsWith(`INSERT INTO \`${sharedDatabase}\`.\`trace_analytics_rollup\``) &&
          query.includes("_org_copy_pending_"),
      );

      const stopped = await copyBack({ window: { since }, flipped: true, target })
        .copy()
        .catch((caught: unknown) => caught);
      const retried = await copyBack({ window: { since }, flipped: true })
        .copy()
        .catch((caught: unknown) => caught);

      expect(stopped).toBeInstanceOf(Error);
      expect(retried).toBeInstanceOf(OrganizationCopyRefusedError);
      expect(retried instanceof Error ? retried.message : "").toContain(
        "trace_analytics_rollup: an earlier catch-up stopped while adding its rows",
      );
      expect(await acmeSpans()).toBe(before);
    });
  });

  describe("given bases and catch-up marks on shared from an earlier cycle", () => {
    /** @scenario "A full copy back with --replace-existing leaves shared holding exactly the organization's server's rows" */
    it("drops them on a full copy back with --replace-existing, so no catch-up starts from them", async () => {
      expect(await acmeCopyTables()).not.toEqual([]);

      await copyBack({ replaceExisting: true }).copy();

      expect(await acmeCopyTables()).toEqual([]);
      // ACME's server holds 12, then 4 more in each of the three cycles above.
      expect(await acmeSpans()).toBe(24);
      expect(await globexOnShared()).toEqual(globexBefore);
    });
  });
});
