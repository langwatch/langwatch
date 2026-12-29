/**
 * @vitest-environment node
 * The upgrade's own ClickHouse reconciler, on a migrated database that has no retention rules.
 * Spec: packages/clickhouse-migrations/specs/retention-rule.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { hasRetentionTTL, TABLE_TTL_CONFIG } from "@langwatch/clickhouse-migrations";
import { startMigratedTestClickHouse } from "@langwatch/clickhouse-migrations/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { imageReconcilers } from "../image-upgrade.ts";

const RETAINED = TABLE_TTL_CONFIG.filter((config) => config.retentionTTLColumn !== undefined)
  .map((config) => config.table)
  .toSorted();

describe("given a migrated database whose tables have no retention rule", () => {
  let client: ClickHouseClient;
  let url: string;

  async function findRuledTables(): Promise<string[]> {
    const result = await client.query({
      query:
        "SELECT name, engine_full FROM system.tables WHERE database = currentDatabase() ORDER BY name",
      format: "JSONEachRow",
    });
    const tables = await result.json<{ name: string; engine_full: string }>();
    return tables
      .filter(({ name, engine_full }) => RETAINED.includes(name) && hasRetentionTTL(engine_full))
      .map(({ name }) => name);
  }

  async function findMutations() {
    const result = await client.query({
      query:
        "SELECT table, mutation_id, command FROM system.mutations WHERE database = currentDatabase() ORDER BY ALL",
      format: "JSONEachRow",
    });
    return result.json();
  }

  beforeAll(async () => {
    const endpoint = await startMigratedTestClickHouse({
      suite: "upgrade-retention-rule",
      name: "tables",
      environment: process.env,
    });
    url = endpoint.url;
    client = createClient({ url });
    for (const table of await findRuledTables()) {
      await client.command({ query: `ALTER TABLE ${table} REMOVE TTL` });
    }
  }, 600_000);

  afterAll(() => client?.close());

  describe("when the reconciler of the upgrade runs", () => {
    /** @scenario "The upgrade writes the retention rule on a database that lacks it" */
    it("writes the rule on every table that stores a retention, and rewrites no data", async () => {
      expect(await findRuledTables()).toEqual([]);
      const mutations = await findMutations();

      const reconcilers = imageReconcilers({
        inputs: { environment: { CLICKHOUSE_URL: url, PATH: process.env.PATH } },
      });
      expect(reconcilers).toHaveLength(1);
      for (const reconciler of reconcilers) {
        await reconciler.run({ signal: new AbortController().signal });
      }

      expect(await findRuledTables()).toEqual(RETAINED);
      expect(await findMutations()).toEqual(mutations);
    }, 120_000);
  });
});
