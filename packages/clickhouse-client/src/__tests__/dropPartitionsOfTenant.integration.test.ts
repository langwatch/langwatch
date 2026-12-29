/** @vitest-environment node */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startTestClickHouseEndpoints } from "../clickhouse-test-endpoints.ts";
import { dropPartitionsOfTenant } from "../dropPartitionsOfTenant.ts";

describe("dropPartitionsOfTenant", () => {
  let client: ClickHouseClient;

  beforeAll(async () => {
    const [endpoint] = await startTestClickHouseEndpoints({
      suite: "drop-partitions-of-tenant",
      names: ["schema"],
      environment: process.env,
    });
    if (!endpoint) throw new Error("No ClickHouse endpoint was provisioned for the suite");
    client = createClient({ url: endpoint.url });
    await client.command({ query: "DROP TABLE IF EXISTS weekly SYNC" });
    await client.command({
      query:
        "CREATE TABLE weekly (TenantId String, Week UInt32) ENGINE = MergeTree " +
        "PARTITION BY Week ORDER BY TenantId",
    });
  }, 120_000);

  afterAll(async () => {
    await client?.close();
  });

  describe("when one week holds another tenant's rows too", () => {
    it("drops the weeks of the tenant alone, and leaves the shared week whole", async () => {
      await client.insert({
        table: "weekly",
        values: [
          { TenantId: "done", Week: 1 },
          { TenantId: "done", Week: 2 },
          { TenantId: "done", Week: 3 },
          { TenantId: "other", Week: 3 },
        ],
        format: "JSONEachRow",
      });

      await dropPartitionsOfTenant({ client, tenantId: "done" });

      const left = await client.query({
        query: "SELECT TenantId, Week FROM weekly ORDER BY TenantId",
        format: "JSONEachRow",
      });
      expect(await left.json()).toEqual([
        { TenantId: "done", Week: 3 },
        { TenantId: "other", Week: 3 },
      ]);
    });
  });
});
