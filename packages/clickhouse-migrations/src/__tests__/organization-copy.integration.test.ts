/** @vitest-environment node */

/**
 * One organization's rows copied between two migrated databases on one server, the target
 * pulling them through remote() as it would from the shared server.
 * Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  OrganizationCopyRefusedError,
  type CopyWindow,
  type OrganizationCopyReport,
} from "../organization-copy.report.ts";
import { ClickHouseOrganizationCopy } from "../organization-copy.ts";
import { startMigratedTestClickHouse } from "../testing/migrated-test-clickhouse.ts";

const enabled = Boolean(process.env.LANGWATCH_TEST_CLICKHOUSE_URL ?? process.env.CI);
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const TENANTS = ["org_1", "project_a", "project_b"];
/** Rollups projections write with no write-time column: a delta copy cannot window them. */
const ROLLUPS_WITHOUT_WRITE_TIME = ["evaluation_analytics_rollup", "trace_analytics_rollup"];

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

describe.skipIf(!enabled)("ClickHouseOrganizationCopy", () => {
  let admin: ClickHouseClient;
  let source: ClickHouseClient;
  let target: ClickHouseClient;
  let sourceDatabase = "";
  let targetDatabase = "";
  let password = "";
  let user = "";

  const copyWith = (window: CopyWindow = {}, excluded: readonly string[] = []) =>
    ClickHouseOrganizationCopy.create({
      source,
      target,
      sourceDatabase,
      targetDatabase,
      // remote() runs inside the server itself, so its own native port answers.
      access: { address: "localhost:9000", secure: false, user, password },
      tenantIds: TENANTS,
      window,
      excluded,
    });

  /** Recent times: the tables' retention TTLs drop old rows as they are written. */
  const insertSummary = ({
    tenant,
    trace,
    hoursAgo,
  }: {
    tenant: string;
    trace: string;
    hoursAgo: number;
  }) =>
    source.command({
      query: `INSERT INTO trace_summaries (TenantId, TraceId, OccurredAt, CreatedAt, UpdatedAt) SELECT '${tenant}', '${trace}', at, at, at FROM (SELECT now64(3) - toIntervalHour(${hoursAgo}) AS at)`,
    });

  beforeAll(async () => {
    const environment = process.env;
    const sourceEndpoint = await startMigratedTestClickHouse({
      suite: "organization-copy",
      name: `source_${RUN}`,
      environment,
    });
    const targetEndpoint = await startMigratedTestClickHouse({
      suite: "organization-copy",
      name: `target_${RUN}`,
      environment,
    });
    sourceDatabase = sourceEndpoint.database;
    targetDatabase = targetEndpoint.database;
    const server = serverUrlOf(sourceEndpoint.url);
    user = decodeURIComponent(server.username) || "default";
    password = decodeURIComponent(server.password);
    admin = createClient({ url: server.toString() });
    source = createClient({ url: sourceEndpoint.url });
    target = createClient({ url: targetEndpoint.url });

    await insertSummary({ tenant: "project_a", trace: "t1", hoursAgo: 48 });
    await insertSummary({ tenant: "project_b", trace: "t2", hoursAgo: 47 });
    await insertSummary({ tenant: "project_other", trace: "t3", hoursAgo: 46 });
  });

  afterAll(async () => {
    if (admin === undefined) return;
    for (const database of [sourceDatabase, targetDatabase]) {
      if (database !== "")
        await admin.command({ query: `DROP DATABASE IF EXISTS ${database} SYNC` });
    }
    await Promise.allSettled([admin.close(), source.close(), target.close()]);
  });

  describe("given a migrated source holding two organizations' rows and an empty target", () => {
    /** @scenario "A dry run prints the plan and writes nothing" */
    it("plans the copy with the source rows and writes nothing", async () => {
      const report = await copyWith().plan();

      expect(report.refusals).toEqual([]);
      expect(tableReport({ report, table: "trace_summaries" })).toMatchObject({
        verdict: "planned",
        sourceRows: 2,
        targetRowsBefore: 0,
      });
      expect(tableReport({ report, table: "trace_summaries_id_index" }).plan.action).toBe("refill");
      expect(await rows({ client: target, sql: "SELECT count() AS n FROM trace_summaries" })).toBe(
        0,
      );
    });

    /** @scenario "The copy moves only the organization's rows and verifies them" */
    it("copies only the organization's rows, refills the view's target once and verifies both", async () => {
      const report = await copyWith().copy();

      expect(tableReport({ report, table: "trace_summaries" })).toMatchObject({
        verdict: "match",
        sourceRows: 2,
        targetRowsAfter: 2,
      });
      expect(tableReport({ report, table: "trace_summaries_id_index" })).toMatchObject({
        verdict: "match",
        targetRowsAfter: 2,
      });
      expect(
        await rows({
          client: target,
          sql: "SELECT count() AS n FROM trace_summaries WHERE TenantId = 'project_other'",
        }),
      ).toBe(0);
      expect(
        await rows({ client: target, sql: "SELECT count() AS n FROM trace_summaries_id_index" }),
      ).toBe(2);
    });

    /** @scenario "A second full copy is refused before it writes" */
    it("refuses a second full copy before writing a row", async () => {
      const error = await copyWith()
        .copy()
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(OrganizationCopyRefusedError);
      expect(error instanceof Error ? error.message : "").toContain("trace_summaries");
      expect(await rows({ client: target, sql: "SELECT count() AS n FROM trace_summaries" })).toBe(
        2,
      );
    });

    /** @scenario "A delta copy takes only rows written inside its window" */
    it("copies only the rows written inside the window, counting nothing twice", async () => {
      await insertSummary({ tenant: "project_a", trace: "t4", hoursAgo: 0 });
      const since = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();

      const refused = await copyWith({ since })
        .copy()
        .catch((caught: unknown) => caught);
      const report = await copyWith({ since }, ROLLUPS_WITHOUT_WRITE_TIME).copy();

      expect(refused).toBeInstanceOf(OrganizationCopyRefusedError);
      expect(refused instanceof Error ? refused.message : "").toContain("trace_analytics_rollup");

      expect(tableReport({ report, table: "trace_summaries" })).toMatchObject({
        verdict: "match",
        sourceRows: 1,
        targetRowsAfter: 1,
      });
      expect(await rows({ client: target, sql: "SELECT count() AS n FROM trace_summaries" })).toBe(
        3,
      );
      expect(
        await rows({
          client: target,
          sql: "SELECT count() AS n FROM trace_summaries_id_index FINAL",
        }),
      ).toBe(3);
    });
  });
});
