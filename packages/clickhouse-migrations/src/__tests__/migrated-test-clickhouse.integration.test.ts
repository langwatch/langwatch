/** @vitest-environment node */

/**
 * A suite's migrated database, copied from the server's migrated template once and reused after.
 * Spec: specs/ci/package-suite-integration-lane.feature
 */
import { createClient } from "@clickhouse/client";
import { afterAll, describe, expect, it } from "vitest";

import { startMigratedTestClickHouse } from "../testing/migrated-test-clickhouse.ts";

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
});
