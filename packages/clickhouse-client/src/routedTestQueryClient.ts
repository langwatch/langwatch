/**
 * The process's routed client over a shared endpoint and private ones, as a deployment with
 * private ClickHouse routes builds it: `privateRoutes()` lists the private organizations.
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";

import { ClickHouseQueryClient } from "./client.ts";
import { ClickHouseConfigService } from "./config.ts";
import {
  type ClickHouseClientCreationInput,
  ClickHouseClientFactory,
  ClickHouseConnection,
} from "./connection.ts";
import { DEFAULT_CLICKHOUSE_SETTINGS } from "./managed-client.ts";
import { routingDriver } from "./routingDriver.ts";
import {
  createTenantRouter,
  parseRoutingTable,
  PRIVATE_ROUTE_ENV_PREFIX,
  type TenantDirectory,
} from "./tenancy.ts";
import { TenantGuard } from "./tenantGuard.ts";

type ClosableClient = ClickHouseClient & { close(): Promise<void> };

class VendorClientFactory extends ClickHouseClientFactory<ClosableClient> {
  create(input: ClickHouseClientCreationInput): ClosableClient {
    return createClient({
      url: input.url,
      max_open_connections: input.maxOpenConnections,
      clickhouse_settings: {
        ...DEFAULT_CLICKHOUSE_SETTINGS,
        date_time_input_format: "best_effort",
      },
    });
  }
}

/** A routed client: each organization in `privateUrls` on its own endpoint, the rest shared. */
export function routedTestQueryClient({
  sharedUrl,
  privateUrls,
  directory,
}: {
  /** Absent for an install where every tenant is private. */
  sharedUrl?: string | undefined;
  /** Private endpoint URL per organization id. */
  privateUrls: Readonly<Record<string, string>>;
  directory: TenantDirectory;
}): { client: ClickHouseQueryClient; close: () => Promise<void> } {
  const unroutable = Object.keys(privateUrls).find(
    (organizationId) => organizationId.includes("__") || organizationId.startsWith("_"),
  );
  if (unroutable !== undefined) {
    throw new Error(
      `Organization id "${unroutable}" holds "__" or starts with "_"; name it with privateRouteOrgId.`,
    );
  }
  const table = parseRoutingTable(
    Object.fromEntries(
      Object.entries(privateUrls).map(([organizationId, url]) => [
        `${PRIVATE_ROUTE_ENV_PREFIX}test__${organizationId}`,
        url,
      ]),
    ),
  );
  const configuration = ClickHouseConfigService.create().resolve({
    shared: sharedUrl === undefined ? undefined : { url: sharedUrl, cluster: "test" },
    privateRoutes: [...table.routes].map(([organizationId, url]) => ({
      organizationId,
      url,
      cluster: "test",
    })),
  });
  const connection = ClickHouseConnection.create({
    configuration,
    router: createTenantRouter({ table, directory }),
    clientFactory: new VendorClientFactory(),
  });
  const client = new ClickHouseQueryClient({
    tenantGuard: new TenantGuard(),
    driver: routingDriver(connection),
    privateRoutes: table.routes,
    organizationOf: (tenantId) => connection.organizationOf(tenantId),
    targetOfOrganization: (organizationId) => connection.targetOfOrganization(organizationId),
    servingServerOf: (organizationId) => connection.servingServerOf(organizationId),
  });
  return { client, close: () => connection.closeOnce() };
}
