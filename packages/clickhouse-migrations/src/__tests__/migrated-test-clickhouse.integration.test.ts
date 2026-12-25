/** @vitest-environment node */

/**
 * A suite's migrated database, copied from the server's migrated template once and reused after.
 * Spec: specs/ci/package-suite-integration-lane.feature
 */
import { createClient } from "@clickhouse/client";
import { afterAll, describe, expect, it } from "vitest";

import { startMigratedTestClickHouse } from "../testing/migrated-test-clickhouse.ts";
import { reconcileTTL } from "../ttl.reconciler.ts";

const enabled = Boolean(process.env.LANGWATCH_TEST_CLICKHOUSE_URL ?? process.env.CI);
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const suite = { suite: "migrated-reuse", name: RUN, environment: process.env };

describe.skipIf(!enabled)("startMigratedTestClickHouse", () => {
  let database = "";
  let rootUrl = "";

  afterAll(async () => {
    if (!rootUrl) return;
    const admin = createClient({ url: rootUrl });
    await admin.command({ query: `DROP DATABASE IF EXISTS ${database} SYNC` });
    await admin.close();
  });

  describe("given a suite whose database was copied from the migrated template", () => {
    /** @scenario "A suite's migrated database is copied once and reused after" */
    it("answers the same database with the rows the suite wrote when asked again", async () => {
      const first = await startMigratedTestClickHouse(suite);
      database = first.database;
      const root = new URL(first.url);
      root.pathname = "/";
      rootUrl = root.toString();
      const client = createClient({ url: first.url });
      await client.command({ query: "CREATE TABLE written (id UInt8) ENGINE = TinyLog" });
      await client.command({ query: "INSERT INTO written VALUES (1)" });

      const again = await startMigratedTestClickHouse(suite);
      const result = await client.query({
        query: "SELECT count() AS n FROM written",
        format: "JSONEachRow",
      });
      const tables = await client.query({
        query: "SELECT count() AS n FROM system.tables WHERE database = currentDatabase()",
        format: "JSONEachRow",
      });

      expect(again).toEqual(first);
      const [written] = await result.json<{ n: string | number }>();
      expect(Number(written?.n)).toBe(1);
      const [copied] = await tables.json<{ n: string | number }>();
      expect(Number(copied?.n)).toBeGreaterThan(10);
      await client.close();
    });
  });

  describe("given rows written with a fixed date years ago", () => {
    /** @scenario "A test row with a fixed date outlives its table's retention" */
    it("keeps them through a merge until a test starts retention merges on its table", async () => {
      const { url } = await startMigratedTestClickHouse(suite);
      await reconcileTTL({ connectionUrl: url, managedTables: ["trace_summaries"] });
      const client = createClient({ url });
      const occurredAt = "2020-01-01 00:00:00.000";
      await client.insert({
        table: "trace_summaries",
        format: "JSONEachRow",
        values: [{ TenantId: RUN, TraceId: "old", OccurredAt: occurredAt, _retention_days: 308 }],
      });
      await client.insert({
        table: "gateway_spend",
        format: "JSONEachRow",
        values: [{ TenantId: RUN, OccurredAt: occurredAt }],
      });
      const rowsAfterMerge = async (table: string) => {
        await client.command({ query: `OPTIMIZE TABLE ${table} FINAL` });
        const result = await client.query({
          query: `SELECT count() AS n FROM ${table} WHERE TenantId = {tenant:String}`,
          query_params: { tenant: RUN },
          format: "JSONEachRow",
        });
        const [row] = await result.json<{ n: string | number }>();
        return Number(row?.n);
      };

      expect(await rowsAfterMerge("trace_summaries")).toBe(1);
      expect(await rowsAfterMerge("gateway_spend")).toBe(1);

      await client.command({ query: "SYSTEM START TTL MERGES trace_summaries" });
      expect(await rowsAfterMerge("trace_summaries")).toBe(0);
      await client.close();
    });
  });
});
