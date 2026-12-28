/**
 * @vitest-environment node
 * @integration
 * The test server has only the `default` policy (no `cold` volume),
 * so the tables use `TO DISK 'default'`.
 * Spec: packages/clickhouse-migrations/specs/cold-storage-disabled-ttl.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { startTestClickHouseEndpoints } from "@langwatch/clickhouse-client/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { reconcileTTL } from "../ttl.reconciler.ts";

const RETENTION =
  "if(_retention_days > 0, toDateTime(StartTime) + toIntervalDay(_retention_days), toDateTime('2106-01-01'))";
const OWN_DELETE = "toDateTime(StartedAt) + toIntervalDay(90)";
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

describe("reconcileTTL() with cold storage disabled", () => {
  let client: ClickHouseClient;
  let url: string;
  let database: string;

  async function engineFull(table: string): Promise<string> {
    const result = await client.query({
      query:
        "SELECT engine_full FROM system.tables WHERE database = {database:String} AND name = {table:String}",
      query_params: { database, table },
      format: "JSONEachRow",
    });
    const [row] = await result.json<{ engine_full: string }>();
    return row?.engine_full ?? "";
  }

  beforeAll(async () => {
    const [endpoint] = await startTestClickHouseEndpoints({
      suite: "ttl-cold-off",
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
      TTL toDateTime(EndTime) + INTERVAL 49 DAY TO DISK 'default', ${RETENTION} DELETE`,
    });
    await client.command({
      query: `CREATE TABLE dspy_steps (
        TenantId String, CreatedAt DateTime64(3), _retention_days UInt16
      )
      ENGINE = MergeTree ORDER BY (TenantId)
      TTL toDateTime(CreatedAt) + INTERVAL 49 DAY TO DISK 'default'`,
    });
    await client.command({
      query: `CREATE TABLE suite_runs (
        TenantId String, StartedAt DateTime64(3), _retention_days UInt16
      )
      ENGINE = MergeTree ORDER BY (TenantId)
      TTL ${OWN_DELETE}`,
    });
    await client.command({ query: "INSERT INTO stored_spans VALUES ('t', now(), now(), 49)" });
    await client.command({ query: "INSERT INTO dspy_steps VALUES ('t', now(), 49)" });

    await reconcileTTL({
      connectionUrl: url,
      coldStorageEnabled: false,
    });
  }, 120_000);

  afterAll(async () => {
    if (!client) return;
    await client.command({ query: `DROP DATABASE IF EXISTS ${database} SYNC` });
    await client.close();
  });

  describe("when a table TTL has a move clause and a retention DELETE clause", () => {
    /** @scenario "Turning cold storage off drops the move clause and keeps the DELETE clauses" */
    it("leaves only the DELETE clause, as stored, and starts no mutation", async () => {
      const stored = await engineFull("stored_spans");
      expect(stored).not.toMatch(/\bTO (VOLUME|DISK)\b/);
      expect(stored).toContain(`TTL ${RETENTION}`);

      const mutations = await client.query({
        query: "SELECT count() AS n FROM system.mutations WHERE database = {database:String}",
        query_params: { database },
        format: "JSONEachRow",
      });
      const [row] = await mutations.json<{ n: string | number }>();
      expect(Number(row?.n)).toBe(0);
    });
  });

  describe("when a table TTL has only a move clause", () => {
    /** @scenario "Turning cold storage off puts the retention rule in place of a TTL that only moved parts" */
    it("writes the retention rule in its place", async () => {
      const stored = await engineFull("dspy_steps");
      expect(stored).not.toMatch(/\bTO (VOLUME|DISK)\b/);
      expect(stored).toContain("toDateTime(CreatedAt) + toIntervalDay(_retention_days)");
    });
  });

  describe("when a table has the operator's own DELETE clause without WHERE", () => {
    /** @scenario "A table with an operator's own DELETE clause without WHERE is left as it is" */
    it("leaves that table and still writes the rule on the others", async () => {
      const own = await engineFull("suite_runs");
      expect(own).toContain(`TTL ${OWN_DELETE}`);
      expect(own).not.toContain("_retention_days");
      expect(await engineFull("dspy_steps")).toContain("_retention_days");
    });

    it("is what ClickHouse needs: it refuses the retention rule beside that clause", async () => {
      const both = client.command({
        query: `ALTER TABLE suite_runs MODIFY TTL ${OWN_DELETE}, ${RETENTION.replaceAll("StartTime", "StartedAt")} DELETE`,
      });
      await expect(both).rejects.toThrow("More than one DELETE TTL expression without WHERE");
    });
  });

  describe("when the reconciler runs again", () => {
    it("finds nothing left to change", async () => {
      const before = [await engineFull("stored_spans"), await engineFull("dspy_steps")];
      await reconcileTTL({
        connectionUrl: url,
        coldStorageEnabled: false,
      });
      expect([await engineFull("stored_spans"), await engineFull("dspy_steps")]).toEqual(before);
    });
  });
});
