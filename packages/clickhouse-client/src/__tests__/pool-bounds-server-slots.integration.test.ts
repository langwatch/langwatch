/** @vitest-environment node */

/**
 * The derived pool bounds one process's statements: the server user's cap equals the derived
 * size, so a statement over it answers 202. Spec: specs/clickhouse/single-client-access.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ClickHouseConfigService } from "../config.ts";
import {
  ClickHouseClientFactory,
  type ClickHouseClientCreationInput,
  ClickHouseConnection,
} from "../connection.ts";
import { createTenantRouter } from "../tenancy.ts";

const BASE_URL = process.env.LANGWATCH_TEST_CLICKHOUSE_URL;
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const USER = `lw_pool_bound_${RUN}`;
const PASSWORD = `pw_${RUN}`;
const SERVER_SLOTS = 2;
const STATEMENTS = 8;

class VendorFactory extends ClickHouseClientFactory<ClickHouseClient> {
  create(input: ClickHouseClientCreationInput): ClickHouseClient {
    return createClient({ url: input.url, max_open_connections: input.maxOpenConnections });
  }
}

function userUrl(): string {
  const url = new URL(BASE_URL ?? "");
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

describe.skipIf(!BASE_URL)("a process's ClickHouse pool against the server's slots", () => {
  let root: ClickHouseClient;

  beforeAll(async () => {
    root = createClient({ url: BASE_URL });
    await root.command({
      query: `CREATE USER ${USER} IDENTIFIED WITH plaintext_password BY '${PASSWORD}'
        SETTINGS max_concurrent_queries_for_user = ${SERVER_SLOTS}`,
    });
  });

  afterAll(async () => {
    await root?.command({ query: `DROP USER IF EXISTS ${USER}` });
    await root?.close();
  });

  describe("given a fleet of three processes sharing a budget that leaves each two slots", () => {
    /** @scenario "the derived pool keeps a process inside its share of the server's slots" */
    it("sends no more statements at once than the share, so the server refuses none", async () => {
      const configuration = ClickHouseConfigService.create().resolve({
        shared: { url: userUrl(), cluster: "test" },
        privateRoutes: [],
        // floor(9 * 0.7 / 3) = 2: the server's slots for this user.
        poolSizing: { replicas: 3, serverMaxConcurrentQueries: 9 },
      });
      expect(configuration.poolSizing.size).toBe(SERVER_SLOTS);
      const connection = ClickHouseConnection.create({
        configuration,
        router: createTenantRouter({
          table: { routes: new Map(), skipped: [], ambiguous: [] },
          directory: { organizationForTenant: async () => "org_shared" },
        }),
        clientFactory: new VendorFactory(),
      });

      try {
        const results = await sleepers(connection.shared());

        expect(results.filter((r) => r.status === "rejected")).toEqual([]);
      } finally {
        await connection.closeOnce();
      }
    });

    /** @scenario "the derived pool keeps a process inside its share of the server's slots" */
    it("is what keeps it there: a client over the share is refused with 202", async () => {
      const unbounded = createClient({ url: userUrl(), max_open_connections: STATEMENTS });

      try {
        const results = await sleepers(unbounded);
        const refused = results.flatMap((r) => (r.status === "rejected" ? [r.reason] : []));

        expect(refused.length).toBeGreaterThan(0);
        expect(refused[0]).toMatchObject({ code: "202" });
      } finally {
        await unbounded.close();
      }
    });
  });
});
