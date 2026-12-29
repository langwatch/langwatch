/**
 * @vitest-environment node
 * Runs every shipped migration on an empty database of its own, not on a copy of a migrated one.
 * Spec: packages/clickhouse-migrations/specs/retention-rule.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { startTestClickHouseEndpoints } from "@langwatch/clickhouse-client/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { migrateClickHouseEndpoint } from "../clickhouse-migrate.task.ts";
import { hasRetentionTTL, reconcileTTL, TABLE_TTL_CONFIG } from "../ttl.reconciler.ts";

const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const RETAINED = TABLE_TTL_CONFIG.filter((config) => config.retentionTTLColumn !== undefined)
  .map((config) => config.table)
  .toSorted();

describe("given an empty database", () => {
  let admin: ClickHouseClient;
  let client: ClickHouseClient;
  let url: string;
  let database: string;

  async function findDefinitions() {
    const result = await client.query({
      query:
        "SELECT name, engine_full FROM system.tables WHERE database = currentDatabase() ORDER BY name",
      format: "JSONEachRow",
    });
    return result.json<{ name: string; engine_full: string }>();
  }

  beforeAll(async () => {
    const [endpoint] = await startTestClickHouseEndpoints({
      suite: "retention-rule",
      names: ["server"],
      environment: process.env,
    });
    if (!endpoint) throw new Error("No ClickHouse endpoint was provisioned");
    database = `${endpoint.database}_${RUN}`;
    admin = createClient({ url: endpoint.url });
    await admin.command({ query: `CREATE DATABASE ${database}` });
    const own = new URL(endpoint.url);
    own.pathname = `/${database}`;
    url = own.toString();
    client = createClient({ url });
    const { PATH, HOME } = process.env;
    await migrateClickHouseEndpoint({ url, source: { PATH, HOME } });
  }, 600_000);

  afterAll(async () => {
    await client?.close();
    await admin?.command({ query: `DROP DATABASE IF EXISTS ${database} SYNC` });
    await admin?.close();
  }, 120_000);

  describe("when the migrations and the TTL reconciliation have run on it once", () => {
    /** @scenario "A new database has the retention rule on every table that stores a retention" */
    it("has the retention rule on every table that stores a retention", async () => {
      const definitions = await findDefinitions();
      const ruled = definitions
        .filter(({ engine_full }) => hasRetentionTTL(engine_full))
        .map(({ name }) => name);
      expect(RETAINED.filter((table) => !ruled.includes(table))).toEqual([]);
    });

    /** @scenario "A new database has the retention rule on every table that stores a retention" */
    it("is left as it is by a second reconciliation", async () => {
      const before = await findDefinitions();
      await reconcileTTL({ connectionUrl: url });
      expect(await findDefinitions()).toEqual(before);
    });
  });
});
