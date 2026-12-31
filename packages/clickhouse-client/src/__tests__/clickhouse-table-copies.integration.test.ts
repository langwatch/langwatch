/** @vitest-environment node */

/**
 * Tables of its own for a suite that stops merges, beside the migrated ones its lane shares.
 * Spec: specs/ci/package-suite-integration-lane.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startEmptyTableCopies, startTestDatabase } from "../clickhouse-test-endpoints.ts";

let shared: ClickHouseClient;
let own: ClickHouseClient;
let copies: Awaited<ReturnType<typeof startEmptyTableCopies>>;
let sharedDatabase: string;

async function countOf(client: ClickHouseClient, sql: string): Promise<number> {
  const result = await client.query({ query: sql, format: "JSONEachRow" });
  const [row] = await result.json<{ n: string }>();
  return Number(row?.n);
}

beforeAll(async () => {
  const endpoint = await startTestDatabase({ suite: "table-copies", environment: process.env });
  sharedDatabase = endpoint.database;
  shared = createClient({ url: endpoint.url });
  await shared.command({
    query: "CREATE TABLE runs (id UInt64, value UInt64) ENGINE = MergeTree ORDER BY id",
  });
  await shared.command({ query: "INSERT INTO runs VALUES (1, 1), (2, 2)" });
  copies = await startEmptyTableCopies({
    url: endpoint.url,
    suite: "table-copies-own",
    tables: ["runs"],
  });
  own = createClient({ url: copies.url });
}, 120_000);

afterAll(async () => {
  await own?.close();
  await copies?.drop();
  await shared?.command({ query: `DROP DATABASE IF EXISTS ${sharedDatabase} SYNC` });
  await shared?.close();
});

describe("given a table that other test files use", () => {
  /** @scenario "A suite that stops merges works on empty copies of its tables" */
  it("holds merges on the copy only, so the shared table's mutation finishes", async () => {
    await own.command({ query: "SYSTEM STOP MERGES runs" });
    expect(await countOf(own, "SELECT count() AS n FROM runs")).toBe(0);
    await own.command({ query: "INSERT INTO runs VALUES (3, 3)" });
    await own.command({ query: "INSERT INTO runs VALUES (4, 4)" });

    await shared.command({
      query: "ALTER TABLE runs DELETE WHERE id = 1",
      clickhouse_settings: { mutations_sync: "2" },
    });

    expect(await countOf(shared, "SELECT count() AS n FROM runs")).toBe(1);
    const parts =
      "SELECT count() AS n FROM system.parts WHERE active AND database = currentDatabase() AND table = 'runs'";
    expect(await countOf(own, parts)).toBe(2);
  });
});
