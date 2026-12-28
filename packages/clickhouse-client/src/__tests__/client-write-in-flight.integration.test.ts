/**
 * @vitest-environment node
 * What a real server does with an insert whose caller is told that it failed on its way.
 * Spec: specs/analytics/clickhouse-concurrency-resilience.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startTestClickHouseEndpoints } from "../clickhouse-test-endpoints.ts";
import { ClickHouseQueryClient } from "../client.ts";
import { ClickHouseConfigService } from "../config.ts";
import {
  ClickHouseClientFactory,
  type ClickHouseClientCreationInput,
  ClickHouseConnection,
} from "../connection.ts";
import { RetryPolicy } from "../retry.ts";
import { routingDriver } from "../routingDriver.ts";
import { createTenantRouter, parseRoutingTable } from "../tenancy.ts";
import { TenantGuard } from "../tenantGuard.ts";

const TENANT = "project_acme";
/** The server answers after the client gave up, and the client gives up after its waits ended. */
const WAITS_MS = 300;
const REQUEST_TIMEOUT_MS = 800;
const SERVER_TAKES_MS = 2_000;
const STORED_WITHIN_MS = 15_000;

const SYNC = { async_insert: 0 };
const ASYNC = {
  async_insert: 1,
  wait_for_async_insert: 1,
  async_insert_deduplicate: 0,
  async_insert_use_adaptive_busy_timeout: 0,
  async_insert_busy_timeout_min_ms: SERVER_TAKES_MS,
  async_insert_busy_timeout_max_ms: SERVER_TAKES_MS,
};

class TimedVendorFactory extends ClickHouseClientFactory<ClickHouseClient> {
  constructor(private readonly requestTimeoutMs: number) {
    super();
  }

  create(input: ClickHouseClientCreationInput): ClickHouseClient {
    return createClient({
      url: input.url,
      max_open_connections: input.maxOpenConnections,
      request_timeout: this.requestTimeoutMs,
    });
  }
}

describe("given an insert that is on its way when the waits of its write have ended", () => {
  let url: string;
  let server: ClickHouseClient;
  const opened: ClickHouseConnection<ClickHouseClient>[] = [];

  /** A client of an API process whose requests are cut off after `requestTimeoutMs`. */
  function clientOf(requestTimeoutMs: number): ClickHouseQueryClient {
    const connection = ClickHouseConnection.create({
      configuration: ClickHouseConfigService.create().resolve({ shared: { url, cluster: "test" } }),
      router: createTenantRouter({
        table: parseRoutingTable({}),
        directory: { organizationForTenant: async () => "org_acme" },
      }),
      clientFactory: new TimedVendorFactory(requestTimeoutMs),
    });
    opened.push(connection);
    return new ClickHouseQueryClient({
      driver: routingDriver(connection),
      tenantGuard: new TenantGuard(),
      retries: new RetryPolicy({ baseDelayMs: 10 }),
      writeWaitsWithinMs: WAITS_MS,
    });
  }

  const rowsOf = async ({ table, id }: { table: string; id: string }) => {
    const answer = await server.query({
      query: `SELECT count() AS rows, sum(Amount) AS amount FROM ${table} FINAL WHERE Id = {id:String}`,
      query_params: { id },
      clickhouse_settings: { output_format_json_quote_64bit_integers: 0 },
      format: "JSONEachRow",
    });
    return (await answer.json<{ rows: number; amount: number }>())[0];
  };

  const insertInto = ({
    table,
    id,
    settings,
  }: {
    table: string;
    id: string;
    settings: object;
  }) => ({
    tenantId: TENANT,
    table,
    rows: [{ TenantId: TENANT, Id: id, Amount: 1 }],
    settings: { ...settings },
  });

  beforeAll(async () => {
    const [endpoint] = await startTestClickHouseEndpoints({
      suite: `write-in-flight-${Math.random().toString(36).slice(2, 10)}`,
      names: ["shared"],
      environment: process.env,
    });
    if (!endpoint) throw new Error("A ClickHouse endpoint was not provisioned");
    url = endpoint.url;
    server = createClient({ url });
    const columns = "(TenantId String, Id String, Amount";
    for (const statement of [
      `CREATE TABLE kept_once ${columns} UInt64) ENGINE = ReplacingMergeTree ORDER BY (TenantId, Id)`,
      `CREATE TABLE summed ${columns} SimpleAggregateFunction(sum, UInt64)) ENGINE = AggregatingMergeTree ORDER BY (TenantId, Id)`,
      "CREATE TABLE slept (Slept UInt8) ENGINE = Null",
      // Each insert of a "slow" row takes the server this long after it has read the rows.
      ...["kept_once", "summed"].map(
        (table) =>
          `CREATE MATERIALIZED VIEW ${table}_sleeps TO slept AS ` +
          `SELECT sleepEachRow(${SERVER_TAKES_MS / 1_000}) AS Slept FROM ${table} WHERE Id = 'slow'`,
      ),
    ]) {
      await server.command({ query: statement });
    }
  }, 120_000);

  afterAll(async () => {
    await Promise.all(opened.map((connection) => connection.closeOnce()));
    await server?.command({ query: `DROP DATABASE ${new URL(url).pathname.slice(1)}` });
    await server?.close();
  }, 60_000);

  describe.concurrent.each([
    { kind: "an insert the server runs at once", id: "slow", settings: SYNC },
    { kind: "an async insert that waits for its flush", id: "buffered", settings: ASYNC },
  ])("when the request of $kind is cut off", ({ id, settings }) => {
    it.each([
      { table: "kept_once", twice: { rows: 1, amount: 1 } },
      { table: "summed", twice: { rows: 1, amount: 2 } },
    ])(
      "fails for its caller, is stored all the same, and sent again leaves $twice in $table",
      { timeout: 60_000 },
      /** @scenario "An insert whose request is cut off fails for its caller and may be stored" */
      async ({ table, twice }) => {
        const insert = insertInto({ table, id, settings });

        await expect(clientOf(REQUEST_TIMEOUT_MS).insert(insert)).rejects.toThrow("Timeout error.");
        await expect
          .poll(() => rowsOf({ table, id }), { timeout: STORED_WITHIN_MS, interval: 200 })
          .toEqual({ rows: 1, amount: 1 });
        await new Promise((resolve) => setTimeout(resolve, SERVER_TAKES_MS));
        expect(await rowsOf({ table, id })).toEqual({ rows: 1, amount: 1 });

        await clientOf(STORED_WITHIN_MS).insert(insert);

        expect(await rowsOf({ table, id })).toEqual(twice);
      },
    );
  });
});
