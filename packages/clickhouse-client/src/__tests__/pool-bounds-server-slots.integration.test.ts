/** @vitest-environment node */

/**
 * The derived pool bounds one process's statements: the server user's cap equals the derived
 * size, so a statement over it answers 202. Spec: specs/clickhouse/single-client-access.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startTestClickHouseEndpoints } from "../clickhouse-test-endpoints.ts";
import { ClickHouseConfigService } from "../config.ts";
import {
  ClickHouseClientFactory,
  type ClickHouseClientCreationInput,
  ClickHouseConnection,
} from "../connection.ts";
import { RESTRICTED_READ_CONNECTIONS_PER_PROCESS } from "../pool.ts";
import { createTenantRouter } from "../tenancy.ts";

const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const USER = `lw_pool_bound_${RUN}`;
const PASSWORD = `pw_${RUN}`;
// The main pool (floor(10 * 0.7) - 4 = 3) plus the restricted-read pool (4).
const SERVER_SLOTS = 7;
const STATEMENTS = 10;

class VendorFactory extends ClickHouseClientFactory<ClickHouseClient> {
  create(input: ClickHouseClientCreationInput): ClickHouseClient {
    return createClient({ url: input.url, max_open_connections: input.maxOpenConnections });
  }
}

let baseUrl: string;

function userUrl(): string {
  const url = new URL(baseUrl);
  url.username = USER;
  url.password = PASSWORD;
  url.pathname = "/";
  return url.toString();
}

async function sleepers(client: ClickHouseClient): Promise<PromiseSettledResult<unknown>[]> {
  return Promise.allSettled(
    Array.from({ length: STATEMENTS }, async () => {
      const result = await client.query({ query: "SELECT sleep(0.3) AS s", format: "JSONEachRow" });
      return result.json();
    }),
  );
}

describe("a process's ClickHouse pools against the server's slots", () => {
  let root: ClickHouseClient;

  beforeAll(async () => {
    const [endpoint] = await startTestClickHouseEndpoints({
      suite: "pool-bounds",
      names: ["shared"],
      environment: process.env,
    });
    if (!endpoint) throw new Error("no ClickHouse endpoint started");
    baseUrl = endpoint.url;
    root = createClient({ url: baseUrl });
    await root.command({
      query: `CREATE USER ${USER} IDENTIFIED WITH plaintext_password BY '${PASSWORD}'
        SETTINGS max_concurrent_queries_for_user = ${SERVER_SLOTS}`,
    });
  }, 180_000);

  afterAll(async () => {
    await root?.command({ query: `DROP USER IF EXISTS ${USER}` });
    await root?.close();
  });

  function connect(): ClickHouseConnection<ClickHouseClient> {
    const configuration = ClickHouseConfigService.create().resolve({
      shared: { url: userUrl(), cluster: "test" },
      privateRoutes: [],
      poolSizing: { replicas: 1, serverMaxConcurrentQueries: 10 },
    });
    return ClickHouseConnection.create({
      configuration,
      router: createTenantRouter({
        table: { routes: new Map(), skipped: [], ambiguous: [] },
        directory: { organizationForTenant: async () => "org_shared" },
      }),
      clientFactory: new VendorFactory(),
    });
  }

  describe("given a process whose share of the server is seven slots", () => {
    /** @scenario "the derived pool keeps a process inside its share of the server's slots" */
    it("leaves the restricted-read pool room, so both pools at full load are never refused", async () => {
      const connection = connect();
      const restricted = createClient({
        url: userUrl(),
        max_open_connections: RESTRICTED_READ_CONNECTIONS_PER_PROCESS,
      });

      try {
        const results = (
          await Promise.all([sleepers(connection.shared()), sleepers(restricted)])
        ).flat();

        expect(results.filter((r) => r.status === "rejected")).toEqual([]);
      } finally {
        await connection.closeOnce();
        await restricted.close();
      }
    });

    /** @scenario "the derived pool keeps a process inside its share of the server's slots" */
    it("is what keeps it there: a restricted-read pool over its share is refused with 202", async () => {
      const connection = connect();
      const oversized = createClient({
        url: userUrl(),
        max_open_connections: RESTRICTED_READ_CONNECTIONS_PER_PROCESS + 6,
      });

      try {
        const results = (
          await Promise.all([sleepers(connection.shared()), sleepers(oversized)])
        ).flat();
        const refused = results.flatMap((r) => (r.status === "rejected" ? [r.reason] : []));

        expect(refused.length).toBeGreaterThan(0);
        expect(refused[0]).toMatchObject({ code: "202" });
      } finally {
        await connection.closeOnce();
        await oversized.close();
      }
    });
  });
});
