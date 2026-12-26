/**
 * @vitest-environment node
 * Spec: specs/private-dataplane/clickhouse-managed-server.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { startTestClickHouseEndpoints } from "@langwatch/clickhouse-client/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { setManagedTableSettings } from "../managed-server.table-settings.ts";
import { reconcileTTL } from "../ttl.reconciler.ts";

describe("given a server with a table that has a TTL and one that has none", () => {
  let client: ClickHouseClient;
  let url: string;
  let database: string;

  async function settingsOf(table: string): Promise<string> {
    const result = await client.query({
      query:
        "SELECT engine_full FROM system.tables WHERE database = {database:String} AND name = {table:String}",
      query_params: { database, table },
      format: "JSONEachRow",
    });
    const [row] = await result.json<{ engine_full: string }>();
    return row?.engine_full.split(" SETTINGS ")[1] ?? "";
  }

  beforeEach(async () => {
    const [endpoint] = await startTestClickHouseEndpoints({
      suite: "ttl-merges",
      names: ["tables"],
      environment: process.env,
    });
    if (!endpoint) throw new Error("No ClickHouse endpoint was provisioned");
    // A stable endpoint name reuses one server; each test still gets its own database.
    const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    database = `${endpoint.database}_${run}`;
    const admin = createClient({ url: endpoint.url });
    await admin.command({ query: `CREATE DATABASE ${database}` });
    await admin.close();
    const runUrl = new URL(endpoint.url);
    runUrl.pathname = `/${database}`;
    url = runUrl.toString();
    client = createClient({ url });
    await client.command({
      query: `CREATE TABLE expiring (TenantId String, At DateTime) ENGINE = MergeTree
        ORDER BY TenantId TTL At + INTERVAL 49 DAY`,
    });
    await client.command({
      query: "CREATE TABLE kept (TenantId String) ENGINE = MergeTree ORDER BY TenantId",
    });
  }, 120_000);

  afterEach(async () => {
    await client.command({ query: `DROP DATABASE IF EXISTS ${database} SYNC` });
    await client.close();
  });

  describe("when a managed server's TTLs are reconciled", () => {
    /** @scenario "A managed server rewrites parts for expired rows once a day at most" */
    it("sets one day on the table with a TTL, once", async () => {
      await reconcileTTL({ connectionUrl: url, managed: true });

      expect(await settingsOf("expiring")).toContain("merge_with_ttl_timeout = 86400");
      expect(await settingsOf("kept")).not.toContain("merge_with_ttl_timeout");
      expect(await setManagedTableSettings({ client, database })).toEqual([]);
    });

    /** @scenario "A managed server remembers a thousand deletes and updates of each table" */
    it("keeps a thousand ended deletes and updates on every table", async () => {
      await reconcileTTL({ connectionUrl: url, managed: true });

      expect(await settingsOf("expiring")).toContain("finished_mutations_to_keep = 1000");
      expect(await settingsOf("kept")).toContain("finished_mutations_to_keep = 1000");
    });
  });

  describe("when a self-run server's TTLs are reconciled", () => {
    /** @scenario "A self-run server keeps its own interval for expired rows" */
    it("names no interval", async () => {
      await reconcileTTL({ connectionUrl: url });

      expect(await settingsOf("expiring")).not.toContain("merge_with_ttl_timeout");
      expect(await settingsOf("expiring")).not.toContain("finished_mutations_to_keep");
    });
  });
});
