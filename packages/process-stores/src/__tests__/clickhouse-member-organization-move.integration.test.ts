/** @vitest-environment node */

/**
 * An app process writes for an organization whose move is prepared, on a real ClickHouse. Two of
 * its databases play the two servers, and the record of the move is kept here.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import type { OrganizationMoveState } from "@langwatch/clickhouse-client";
import {
  startTestClickHouseEndpoints,
  type TestClickHouseEndpoint,
} from "@langwatch/clickhouse-client/testing";
import {
  installTestTracing,
  type InstalledTestTracing,
} from "@langwatch/observability/trace/testing";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { buildClickHouse } from "../clickhouse-member.ts";

const enabled = Boolean(process.env.LANGWATCH_TEST_CLICKHOUSE_URL ?? process.env.CI);

const TABLES = [
  "notes (TenantId String, Id String, Note String) ENGINE = MergeTree ORDER BY (TenantId, Id)",
  "notes_per_tenant (TenantId String, Notes UInt64) ENGINE = SummingMergeTree ORDER BY TenantId",
];

describe.skipIf(!enabled)("given a process that writes for an organization that moves", () => {
  let shared: TestClickHouseEndpoint;
  let own: TestClickHouseEndpoint;
  let admin: ClickHouseClient;
  let moveDatabase: string;
  let recorded: OrganizationMoveState;
  let member: ReturnType<typeof buildClickHouse>;
  let tracing: InstalledTestTracing;
  const spans = new InMemorySpanExporter();

  /** One server under its other loopback name, so a span says which of the two URLs it went to. */
  const otherNameOf = (url: string) =>
    url.includes("localhost")
      ? url.replace("localhost", "127.0.0.1")
      : url.replace("127.0.0.1", "localhost");
  const hostOf = (url: string) => new URL(url).hostname;

  const run = (query: string) => admin.command({ query });

  async function rowsOf<Row>(query: string): Promise<Row[]> {
    return (await admin.query({ query, format: "JSONEachRow" })).json<Row>();
  }

  const notesOn = ({ database, tenant }: { database: string; tenant: string }) =>
    rowsOf(`SELECT Id, Note FROM ${database}.notes WHERE TenantId = '${tenant}' ORDER BY Id`);

  const add = ({ tenant, id }: { tenant: string; id: string }) =>
    member.value.insert({
      tenantId: tenant,
      table: "notes",
      rows: [{ TenantId: tenant, Id: id, Note: "first" }],
    });

  const change = ({ tenant, sql }: { tenant: string; sql: string }) =>
    member.value.command({
      tenantId: tenant,
      sql: `ALTER TABLE notes ${sql} SETTINGS mutations_sync = 2`,
      params: { tenantId: tenant },
    });

  beforeAll(() => {
    tracing = installTestTracing({
      provider: new TracerProvider({
        spanProcessors: [new SimpleSpanProcessor({ exporter: spans })],
      }),
    });
  });

  afterAll(() => tracing.uninstall());

  beforeEach(async () => {
    const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const endpoints = await startTestClickHouseEndpoints({
      suite: "organization-move-writes",
      names: [`shared_${suffix}`],
      environment: process.env,
    });
    const [endpoint] = endpoints;
    if (!endpoint) throw new Error("No test database");
    shared = endpoint;
    const server = new URL(shared.url);
    server.pathname = "/";
    admin = createClient({ url: server.toString() });
    // The other server is a second database of the same one, which is a container's own in CI.
    const database = `${shared.database}_new`;
    server.pathname = `/${database}`;
    own = { ...endpoint, database, url: server.toString() };
    await run(`CREATE DATABASE ${database}`);
    for (const { database } of [shared, own]) {
      for (const table of TABLES) await run(`CREATE TABLE ${database}.${table}`);
      await run(
        `CREATE MATERIALIZED VIEW ${database}.notes_mv TO ${database}.notes_per_tenant AS SELECT TenantId, count() AS Notes FROM ${database}.notes GROUP BY TenantId`,
      );
    }
    moveDatabase = `langwatch_move_${suffix}_1`;
    await run(`CREATE DATABASE ${moveDatabase}`);
    await admin.command({
      query: `CREATE TABLE ${moveDatabase}.notes ENGINE = Alias('${shared.database}', 'notes')`,
      clickhouse_settings: { allow_experimental_alias_table_engine: 1 },
    });
    recorded = {
      organizationId: "org_acme",
      number: 1,
      phase: "open",
      writeDatabase: moveDatabase,
      writeRole: null,
      recordedLabel: null,
    };
    member = buildClickHouse({
      config: {
        url: shared.url,
        stagedRoutes: [{ organizationId: "org_acme", label: "acme", url: otherNameOf(own.url) }],
        fastStatementTraceShare: 1,
      },
      directory: {
        organizationForTenant: async (tenantId) =>
          tenantId === "project_acme" ? "org_acme" : "org_globex",
        recordedPrivateDataplaneOf: async () => ({ clickhouseLabel: null, s3Label: null }),
      },
      role: "api",
      moveRecords: { read: async () => [recorded], report: async () => undefined },
    });
    await member.answer?.();
  }, 180_000);

  afterEach(async () => {
    await member.close?.();
    for (const database of [moveDatabase, shared.database, own.database]) {
      await run(`DROP DATABASE IF EXISTS ${database} SYNC`);
    }
    await admin.close();
  });

  /** @scenario "A prepared organization writes through the database of the move" */
  it("writes through the move's database and leaves what a direct write leaves", async () => {
    for (const tenant of ["project_acme", "project_globex"]) {
      for (const id of ["1", "2"]) await add({ tenant, id });
      await change({
        tenant,
        sql: "UPDATE Note = 'second' WHERE TenantId = {tenantId:String} AND Id = '1'",
      });
      await change({ tenant, sql: "DELETE WHERE TenantId = {tenantId:String} AND Id = '2'" });
    }
    await run("SYSTEM FLUSH LOGS query_log");
    const databases = await rowsOf(
      `SELECT current_database AS database, toUInt32(count()) AS writes FROM system.query_log
        WHERE event_date >= yesterday() AND type = 'QueryFinish' AND is_initial_query
          AND query_kind IN ('Insert', 'Alter')
          AND current_database IN ('${moveDatabase}', '${shared.database}')
        GROUP BY database ORDER BY database = '${shared.database}'`,
    );
    const left = [{ Id: "1", Note: "second" }];

    expect(await notesOn({ database: shared.database, tenant: "project_acme" })).toEqual(left);
    expect(await notesOn({ database: shared.database, tenant: "project_globex" })).toEqual(left);
    expect(
      await rowsOf(
        `SELECT TenantId AS tenant, toUInt32(sum(Notes)) AS notes FROM ${shared.database}.notes_per_tenant GROUP BY tenant ORDER BY tenant`,
      ),
    ).toEqual([
      { tenant: "project_acme", notes: 2 },
      { tenant: "project_globex", notes: 2 },
    ]);
    expect(databases).toEqual([
      { database: moveDatabase, writes: 4 },
      { database: shared.database, writes: 4 },
    ]);
  }, 60_000);

  /** @scenario "A process that missed the hold cannot write to the old server" */
  it("holds a write the old server refused, and runs it once after the switch", async () => {
    await run(`DROP DATABASE ${moveDatabase} SYNC`);
    let isStored = false;
    const write = add({ tenant: "project_acme", id: "1" }).then(() => (isStored = true));
    await add({ tenant: "project_globex", id: "1" });
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    const wasStoredBefore = isStored;
    recorded = { ...recorded, number: 3, writeDatabase: null, recordedLabel: "acme" };
    await write;

    expect(wasStoredBefore).toBe(false);
    expect(await notesOn({ database: shared.database, tenant: "project_acme" })).toEqual([]);
    expect(await notesOn({ database: own.database, tenant: "project_acme" })).toEqual([
      { Id: "1", Note: "first" },
    ]);
  }, 60_000);

  /** @scenario "The spans of a moved organization name the server that serves it" */
  it("names the server a read went to before the switch, after it and after the way back", async () => {
    const serverOfARead = async () => {
      spans.reset();
      await member.value.query({
        tenantId: "project_acme",
        table: "notes",
        sql: "SELECT Id FROM notes WHERE TenantId = {tenantId:String}",
        params: { tenantId: "project_acme" },
      });
      const [read] = spans.getFinishedSpans().filter(({ name }) => name === "clickhouse.query");
      return read?.attributes["server.address"];
    };
    const switchTo = async (recordedLabel: string | null) => {
      recorded = {
        ...recorded,
        number: recorded.number + 1,
        writeDatabase: null,
        recordedLabel,
      };
      await vi.waitFor(
        async () =>
          expect(await member.value.targetOf({ tenantId: "project_acme" })).toBe(
            recordedLabel === null ? "shared" : "org_acme",
          ),
        { timeout: 10_000 },
      );
    };
    const before = await serverOfARead();
    await switchTo("acme");
    const after = await serverOfARead();
    await switchTo(null);
    const back = await serverOfARead();

    const [old, new_] = [hostOf(shared.url), hostOf(otherNameOf(own.url))];
    expect([before, after, back]).toEqual([old, new_, old]);
  }, 60_000);
});
