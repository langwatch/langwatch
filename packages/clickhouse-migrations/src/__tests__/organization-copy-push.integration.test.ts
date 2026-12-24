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
import { startMigratedTestClickHouses } from "../testing/migrated-test-clickhouse.ts";

const enabled = Boolean(process.env.LANGWATCH_TEST_CLICKHOUSE_URL ?? process.env.CI);
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const TENANTS = ["org_acme", "project_a", "project_b"];
/** Later than every row, so only the tables a delta takes in full or catches up are written. */
const AFTER_EVERY_ROW: CopyWindow = { since: new Date(Date.now() + 3_600_000).toISOString() };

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

  const pushWith = ({
    window = {},
    live = false,
    address = "localhost:9000",
  }: {
    window?: CopyWindow;
    live?: boolean;
    address?: string;
  } = {}) =>
    ClickHouseOrganizationCopy.create({
      source,
      target,
      sourceDatabase,
      targetDatabase,
      access: { address, secure: false, ...login },
      tenantIds: TENANTS,
      window,
      targetTakesWrites: live,
      push: true,
      targetReplicas: 1,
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
    admin = createClient({ url: server.toString() });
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
});
