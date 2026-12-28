/** @vitest-environment node */

/**
 * One organization's rows written by the source into a target it dials, as shared fills a managed
 * server. Two migrated databases on one native server play the two servers.
 * Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { CopyWindow, OrganizationCopyReport } from "../organization-copy.report.ts";
import { ClickHouseOrganizationCopy } from "../organization-copy.ts";
import {
  A_TABLE_OF_EACH_KIND,
  startMigratedTestClickHouses,
} from "../testing/migrated-test-clickhouse.ts";
import { nativeAddressOf } from "./support/native-address.ts";

const enabled = Boolean(process.env.LANGWATCH_TEST_CLICKHOUSE_URL ?? process.env.CI);
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const TENANTS = ["org_acme", "project_a", "project_b"];
/** Later than every row, so only the tables a delta takes in full or catches up are written. */
const AFTER_EVERY_ROW: CopyWindow = { since: new Date(Date.now() + 3_600_000).toISOString() };

/**
 * The target as a service of three replicas shows it: the database is Replicated, and the replica
 * that answers holds a table's new rows only once the copy asked how far every replica read. The
 * server underneath is one node, so its helper tables stay plain and that is answered here.
 */
function laggingReplicasOf({
  source,
  target,
}: {
  source: ClickHouseClient;
  target: ClickHouseClient;
}) {
  const synced = new Set<string>();
  const readEarly: string[] = [];
  const queued: string[] = [];
  const served = new Set<string>();
  const pushedInto: string[] = [];
  const writtenEarly: string[] = [];
  const nameIn = (query: string) => /`(_org_copy_\w+|trace_summaries)`/g.exec(query)?.[1] ?? "";
  // A push fills a helper table from the source, which names it inside remote().
  const push = source.command.bind(source);
  const pushes = vi.spyOn(source, "command").mockImplementation((params) => {
    const into = /^INSERT INTO FUNCTION [^)]*\b(_org_copy_\w+)/.exec(params.query)?.[1];
    if (into !== undefined) pushedInto.push(into);
    if (into !== undefined && !served.has(into)) writtenEarly.push(into);
    return push(params);
  });
  const command: ClickHouseClient["command"] = (params) => {
    if (params.query.includes("ON CLUSTER")) queued.push(params.query);
    const into = nameIn(/^INSERT INTO (\S+)/.exec(params.query)?.[1] ?? "");
    if (into.startsWith("_org_copy_") && !served.has(into)) writtenEarly.push(into);
    const source = nameIn(/^INSERT INTO .* FROM (\S+) WHERE/.exec(params.query)?.[1] ?? "");
    const isEarly = source !== "" && !synced.has(source);
    if (isEarly) readEarly.push(source);
    const query = params.query.replace("ReplicatedMergeTree()", "MergeTree()");
    return target.command({ ...params, query });
  };
  const query: ClickHouseClient["query"] = (params) => {
    if (params.query.includes("AS serving")) {
      served.add(String(params.query_params?.table));
      return target.query({ ...params, query: "SELECT 3 AS serving" });
    }
    if (params.query.includes("clusterAllReplicas('default', system.replicas)")) {
      const asked: unknown = params.query_params?.tables;
      for (const table of Array.isArray(asked) ? asked : []) synced.add(String(table));
      const all = "SELECT arrayJoin({tables:Array(String)}) AS table";
      return target.query({ ...params, query: `${all}, 1 AS written, 2 AS read, 3 AS answered` });
    }
    if (params.query.includes("clusterAllReplicas('default', system.replication_queue)")) {
      return target.query({ ...params, query: "SELECT '' AS id, '' AS table WHERE 0" });
    }
    const isCount = /^SELECT count\(\) AS rows FROM .*`trace_summaries` FINAL /.test(params.query);
    const isLate = isCount && !synced.has("trace_summaries");
    if (isLate) return target.query({ ...params, query: "SELECT 0 AS rows" });
    if (!params.query.startsWith("SELECT engine FROM system.databases"))
      return target.query(params);
    return target.query({ ...params, query: "SELECT 'Replicated' AS engine" });
  };
  const client = new Proxy(target, {
    get: (client, property) => {
      if (property === "command") return command;
      if (property === "query") return query;
      const value: unknown = Reflect.get(client, property);
      return typeof value === "function" ? value.bind(client) : value;
    },
  });
  return { client, synced, readEarly, queued, pushedInto, writtenEarly, pushes };
}

function verdictFor({ report, table }: { report: OrganizationCopyReport; table: string }) {
  return report.tables.find((entry) => entry.plan.table === table)?.verdict;
}

describe.skipIf(!enabled)("ClickHouseOrganizationCopy pushed by the source", () => {
  let admin: ClickHouseClient;
  let source: ClickHouseClient;
  let target: ClickHouseClient;
  let sourceDatabase = "";
  let targetDatabase = "";
  let login = { user: "", password: "" };
  let serverUrl = "";
  let nativeAddress = "";

  const pushWith = ({
    window = {},
    live = false,
    address = nativeAddress,
    from = source,
    into = target,
    targetReplicas = 1,
    replaceExisting = false,
  }: {
    window?: CopyWindow;
    live?: boolean;
    address?: string;
    from?: ClickHouseClient;
    into?: ClickHouseClient;
    targetReplicas?: number;
    replaceExisting?: boolean;
  } = {}) =>
    ClickHouseOrganizationCopy.create({
      source: from,
      target: into,
      sourceDatabase,
      targetDatabase,
      access: { address, secure: false, ...login },
      tenantIds: TENANTS,
      window,
      targetTakesWrites: live,
      push: true,
      targetCluster: "default",
      targetReplicas,
      replaceExisting,
    });

  const insertSummary = ({ tenant, trace }: { tenant: string; trace: string }) =>
    source.command({
      query: `INSERT INTO trace_summaries (TenantId, TraceId, OccurredAt, CreatedAt, UpdatedAt) SELECT '${tenant}', '${trace}', at, at, at FROM (SELECT now64(3) AS at)`,
    });

  const insertRollup = ({
    tenant,
    spans,
    into = source,
  }: {
    tenant: string;
    spans: number;
    into?: ClickHouseClient;
  }) =>
    into.command({
      query: `INSERT INTO trace_analytics_rollup (TenantId, BucketStart, Model, SpanType, SpanCount) SELECT '${tenant}', toStartOfHour(now64(3)), 'gpt', 'llm', ${spans}`,
    });

  const partitionOf = async (trace: string) => {
    const result = await source.query({
      query:
        "SELECT DISTINCT _partition_id AS id FROM trace_summaries WHERE TraceId = {trace:String}",
      query_params: { trace },
      format: "JSONEachRow",
    });
    const [row] = await result.json<{ id: string }>();
    return row?.id ?? "";
  };

  /** What the target holds, every tenant included. */
  const targetHolds = async () => {
    const result = await target.query({
      query:
        "SELECT (SELECT arraySort(groupArray(TraceId)) FROM trace_summaries FINAL) AS traces, (SELECT toUInt32(count()) FROM trace_summaries_id_index FINAL) AS indexed, (SELECT toUInt32(sum(SpanCount)) FROM trace_analytics_rollup FINAL) AS spans",
      format: "JSONEachRow",
    });
    const [row] = await result.json<{ traces: string[]; indexed: number; spans: number }>();
    return row;
  };

  beforeAll(async () => {
    const [sourceEndpoint, targetEndpoint] = await startMigratedTestClickHouses({
      suite: "organization-copy-push",
      names: [`source_${RUN}`, `target_${RUN}`],
      tables: A_TABLE_OF_EACH_KIND,
      environment: process.env,
    });
    if (!sourceEndpoint || !targetEndpoint) throw new Error("No migrated test databases");
    sourceDatabase = sourceEndpoint.database;
    targetDatabase = targetEndpoint.database;
    const server = new URL(sourceEndpoint.url);
    server.pathname = "/";
    login = {
      user: decodeURIComponent(server.username) || "default",
      password: decodeURIComponent(server.password),
    };
    serverUrl = server.toString();
    admin = createClient({ url: serverUrl });
    nativeAddress = await nativeAddressOf(admin);
    source = createClient({ url: sourceEndpoint.url });
    target = createClient({ url: targetEndpoint.url });

    await insertSummary({ tenant: "project_a", trace: "t1" });
    await insertSummary({ tenant: "project_b", trace: "t2" });
    await insertSummary({ tenant: "project_other", trace: "t_other" });
    await insertRollup({ tenant: "project_a", spans: 3 });
    await insertRollup({ tenant: "project_other", spans: 100 });
  });

  afterAll(async () => {
    if (admin === undefined) return;
    for (const database of [sourceDatabase, targetDatabase]) {
      if (database !== "")
        await admin.command({ query: `DROP DATABASE IF EXISTS ${database} SYNC` });
    }
    await Promise.allSettled([admin.close(), source.close(), target.close()]);
  });

  describe("when the source cannot reach the address of the target", () => {
    /** @scenario "A copy that cannot reach the managed server writes nothing" */
    it("fails naming the table it probed, before it writes a row", async () => {
      const error = await pushWith({ address: "localhost:1" })
        .copy()
        .catch((caught: unknown) => caught);

      expect(error instanceof Error ? error.message : "").toMatch(/^Copying \w+ failed/);
      expect(await targetHolds()).toEqual({ traces: [], indexed: 0, spans: 0 });
    });
  });

  describe("when the full copy, repeated staged deltas and repeated live deltas run", () => {
    /** @scenario "Shared fills a managed server with only the organization's rows" */
    /** @scenario "Shared too old to repeat a push is refused" */
    it("leaves each of the organization's rows once and no other organization's", async () => {
      const sent = vi.spyOn(source, "command");
      const full = await pushWith().copy();
      const inserts = sent.mock.calls.filter(([{ query }]) => query.startsWith("INSERT INTO"));
      sent.mockRestore();
      expect(inserts.length).toBeGreaterThan(0);
      for (const [{ clickhouse_settings }] of inserts) {
        expect(clickhouse_settings).toMatchObject({
          insert_deduplicate: 0,
          deduplicate_insert: "disable",
        });
      }

      expect(verdictFor({ report: full, table: "trace_summaries" })).toBe("match");
      expect(await targetHolds()).toEqual({ traces: ["t1", "t2"], indexed: 2, spans: 3 });

      await insertRollup({ tenant: "project_b", spans: 4 });
      await pushWith({ window: AFTER_EVERY_ROW }).copy();
      await pushWith({ window: AFTER_EVERY_ROW }).copy();
      expect(await targetHolds()).toMatchObject({ spans: 7 });

      // The route goes live: shared took 5 more before the flip and the target takes 10 itself.
      await insertRollup({ tenant: "project_a", spans: 5 });
      await insertRollup({ tenant: "project_a", spans: 10, into: target });
      await pushWith({ window: AFTER_EVERY_ROW, live: true }).copy();
      const again = await pushWith({ window: AFTER_EVERY_ROW, live: true }).copy();

      expect(verdictFor({ report: again, table: "trace_analytics_rollup" })).toBe("skipped");
      expect(await targetHolds()).toEqual({ traces: ["t1", "t2"], indexed: 2, spans: 22 });
    });
  });

  describe("when the organization has rows in 150 weeks", () => {
    /** @scenario "An organization with years of history is copied" */
    it("copies every week", async () => {
      const weeks = async (client: ClickHouseClient) => {
        const result = await client.query({
          query:
            "SELECT toUInt32(count()) AS rows, toUInt32(uniqExact(toYearWeek(toDateTime(EventOccurredAt / 1000)))) AS weeks FROM event_log WHERE TenantId = 'project_a'",
          format: "JSONEachRow",
        });
        return result.json<{ rows: number; weeks: number }>();
      };
      await source.command({
        query:
          "INSERT INTO event_log (TenantId, AggregateType, AggregateId, EventId, EventType, IdempotencyKey, EventOccurredAt, EventTimestamp) " +
          "SELECT 'project_a', 'trace', toString(number), toString(number), 'made_up', toString(number), at, at " +
          "FROM (SELECT number, toUnixTimestamp64Milli(now64(3) - toIntervalWeek(number)) AS at FROM numbers(150))",
        clickhouse_settings: { max_partitions_per_insert_block: "0" },
      });

      const report = await pushWith({ replaceExisting: true }).copy();

      expect(verdictFor({ report, table: "event_log" })).toBe("match");
      expect(await weeks(target)).toEqual([{ rows: 150, weeks: 150 }]);
    });
  });

  describe("when one table holds more than 150 MiB of the organization's rows", () => {
    /** @scenario "A large insert of the copy takes a small part of the server's memory" */
    it("copies every row with 384 MiB of memory for each statement", async () => {
      const id = "toString(number)";
      // Merges of these rows would take memory of their own beside the copy.
      await source.command({ query: "SYSTEM STOP MERGES event_log" });
      await source.command({
        query:
          "INSERT INTO event_log (TenantId, AggregateType, AggregateId, EventId, EventType, IdempotencyKey, EventPayload, EventOccurredAt, EventTimestamp) " +
          `SELECT 'project_a', 'trace', ${id}, ${id}, 'big', ${id}, randomPrintableASCII(10000), at, at ` +
          "FROM (SELECT number, toUnixTimestamp64Milli(now64(3)) AS at FROM numbers(20000))",
        // Written in small parts: the copy is what may need the memory here.
        clickhouse_settings: {
          max_threads: 1,
          max_block_size: "500",
          min_insert_block_size_rows: "0",
          min_insert_block_size_bytes: String(4 * 1024 * 1024),
        },
      });
      const limited = createClient({
        url: serverUrl,
        // A server that finds itself behind remote() writes in process, as two servers never do.
        clickhouse_settings: {
          prefer_localhost_replica: 0,
          max_threads: 2,
          max_memory_usage: String(384 * 1024 * 1024),
        },
      });

      // A server counts what its allocator still keeps of earlier statements as used.
      await source.command({ query: "SYSTEM JEMALLOC PURGE" });

      const report = await pushWith({ from: limited, into: limited, replaceExisting: true })
        .copy()
        .finally(async () => {
          await limited.close();
          // The copies of the next tests need not carry these rows as well.
          for (const client of [source, target]) {
            await client.command({ query: "TRUNCATE TABLE event_log SYNC" });
          }
          await source.command({ query: "SYSTEM START MERGES event_log" });
        });

      expect(verdictFor({ report, table: "event_log" })).toBe("match");
    });
  });

  describe("when the target has three replicas and the one that answers lags", () => {
    /** @scenario "Every replica of a managed server catches up before the copy reads it" */
    /** @scenario "A new helper table is written only once every replica serves it" */
    it("counts a short table again, and reads no helper table, before every replica caught up", async () => {
      const lagging = laggingReplicasOf({ source, target });
      const { client, synced, readEarly, queued, pushedInto, writtenEarly } = lagging;
      const to = { into: client, targetReplicas: 3 };

      const full = await pushWith({ ...to, replaceExisting: true }).copy();
      await pushWith({ ...to, window: AFTER_EVERY_ROW }).copy();
      lagging.pushes.mockRestore();

      expect(verdictFor({ report: full, table: "trace_summaries" })).toBe("match");
      expect(full.shortfalls).toEqual([]);
      expect([...synced].some((name) => name.endsWith("trace_analytics_rollup"))).toBe(true);
      expect(readEarly).toEqual([]);
      expect(queued).toEqual([]);
      expect(writtenEarly).toEqual([]);
      expect(pushedInto.some((name) => name.endsWith("trace_analytics_rollup"))).toBe(true);
      expect(await targetHolds()).toEqual({ traces: ["t1", "t2"], indexed: 2, spans: 12 });
    });

    /** @scenario "Every replica has the late rows before the move looks what is left" */
    it("finds no late row left once it added them", async () => {
      await insertSummary({ tenant: "project_a", trace: "late" });
      const { client, synced, pushes } = laggingReplicasOf({ source, target });
      const read = source.query.bind(source);
      let counted = 0;
      const reads = vi.spyOn(source, "query").mockImplementation((params) => {
        if (!params.query.includes("uniqExact(late_key)")) return read(params);
        if (counted++ === 0 || synced.has("trace_summaries")) return read(params);
        return read({ ...params, query: "SELECT 1 AS rows" });
      });

      const added = await pushWith({ into: client, live: true, targetReplicas: 3 }).addLacking({
        wanted: [
          {
            table: "trace_summaries",
            partitions: [await partitionOf("late")],
            key: ["TenantId", "TraceId"],
            version: "UpdatedAt",
            deleted: [],
            expiresAt: null,
            among: null,
          },
        ],
      });
      reads.mockRestore();
      pushes.mockRestore();

      expect(added).toEqual([{ table: "trace_summaries", added: 1, left: 0 }]);
      expect(await targetHolds()).toMatchObject({ traces: ["late", "t1", "t2"] });
    });
  });
});
