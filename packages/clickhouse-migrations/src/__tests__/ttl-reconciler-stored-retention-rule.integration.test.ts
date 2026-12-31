/**
 * @vitest-environment node
 * @integration
 * The test server has only the `default` policy (no `cold` volume), so the move clause is
 * `TO DISK 'default'`; the unit suite covers the rewrites a tiered table gets.
 * Spec: packages/clickhouse-migrations/specs/stored-retention-rule.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { startTestClickHouseEndpoints } from "@langwatch/clickhouse-client/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { reconcileTTL } from "../ttl.reconciler.ts";

const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const ruleOn = (column: string) =>
  `if(_retention_days > 0, toDateTime(${column}) + toIntervalDay(_retention_days), toDateTime('2106-01-01'))`;
const CONDITION = "WHERE _retention_days > 0";
/** What each table's TTL reads once its move clause is gone. */
const RULES = {
  stored_spans: ruleOn("StartTime"),
  trace_summaries: `${ruleOn("OccurredAt")} ${CONDITION}`,
};

describe("reconcileTTL() on tables that store a retention rule", () => {
  let client: ClickHouseClient;
  let database: string;
  let url: string;

  async function rows<T>(query: string): Promise<T[]> {
    const result = await client.query({
      query,
      query_params: { database },
      format: "JSONEachRow",
    });
    return result.json<T>();
  }

  /** Each table's TTL as ClickHouse stores it. */
  async function storedTTLs(): Promise<Record<string, string>> {
    const tables = await rows<{ name: string; ttl: string }>(
      "SELECT name, extract(engine_full, ' TTL (.*) SETTINGS ') AS ttl FROM system.tables " +
        "WHERE database = {database:String} ORDER BY name",
    );
    return Object.fromEntries(tables.map(({ name, ttl }) => [name, ttl]));
  }

  const reconcile = () => reconcileTTL({ connectionUrl: url, coldStorageEnabled: false });

  beforeAll(async () => {
    const [endpoint] = await startTestClickHouseEndpoints({
      suite: "ttl-stored-rule",
      names: ["tables"],
      environment: process.env,
    });
    if (!endpoint) throw new Error("No ClickHouse endpoint was provisioned");
    // A stable endpoint name reuses one container; each run still gets its own database.
    database = `${endpoint.database}_${RUN}`;
    const admin = createClient({ url: endpoint.url });
    await admin.command({ query: `CREATE DATABASE ${database}` });
    await admin.close();
    const runUrl = new URL(endpoint.url);
    runUrl.pathname = `/${database}`;
    url = runUrl.toString();
    client = createClient({ url });

    await client.command({
      query: `CREATE TABLE stored_spans (
        TenantId String, StartTime DateTime64(3), EndTime DateTime64(3), _retention_days UInt16
      ) ENGINE = MergeTree ORDER BY (TenantId)
      TTL toDateTime(EndTime) + INTERVAL 49 DAY TO DISK 'default', ${ruleOn("StartTime")} DELETE`,
    });
    await client.command({
      query: `CREATE TABLE trace_summaries (
        TenantId String, OccurredAt DateTime64(3), _retention_days UInt16
      ) ENGINE = MergeTree ORDER BY (TenantId)
      TTL toDateTime(OccurredAt) + INTERVAL 49 DAY TO DISK 'default',
        ${ruleOn("OccurredAt")} DELETE ${CONDITION}`,
    });
    await client.command({ query: "INSERT INTO stored_spans VALUES ('t', now(), now(), 49)" });
    await client.command({ query: "INSERT INTO trace_summaries VALUES ('t', now(), 49)" });

    await reconcile();
  }, 120_000);

  afterAll(async () => {
    if (!client) return;
    await client.command({ query: `DROP DATABASE IF EXISTS ${database} SYNC` });
    await client.close();
  });

  describe("when the reconciler drops the move clause", () => {
    /** @scenario "Turning cold storage off keeps the retention rule as stored" */
    it("keeps each rule in the form it was stored in", async () => {
      expect(await storedTTLs()).toEqual(RULES);
    });

    /** @scenario "Reconciling a retention rule starts no work on stored rows" */
    it("starts no mutation", async () => {
      const mutations = await rows(
        "SELECT command FROM system.mutations WHERE database = {database:String}",
      );
      expect(mutations).toEqual([]);
    });
  });

  describe("when the reconciler runs again", () => {
    /** @scenario "A table in sync keeps its retention rule in either form" */
    it("changes neither table's definition", async () => {
      const definitions = () =>
        rows(
          "SELECT name, metadata_modification_time FROM system.tables " +
            "WHERE database = {database:String} ORDER BY name",
        );
      const before = await definitions();
      await reconcile();
      expect(await definitions()).toEqual(before);
      expect(await storedTTLs()).toEqual(RULES);
    });
  });
});
