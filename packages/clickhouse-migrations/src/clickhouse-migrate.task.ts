import {
  ADMIN_ROUTE_ENV_PREFIX,
  administeredRouteOf,
  ClickHouseSchemaLock,
  type ClickHouseServerKind,
  MANAGED_SERVER_CLUSTER,
  parseRoutingTable,
  parseServerKinds,
  parseStagedRoutingTable,
  PRIVATE_ROUTE_ENV_PREFIX,
  privateRouteNameOf,
  privateRouteVariableOf,
  type RoutingTable,
  serverKindOf,
  serverKindsWithoutRoute,
  STAGED_ROUTE_ENV_PREFIX,
} from "@langwatch/clickhouse-client";
import { createLogger } from "@langwatch/observability";
import { Task } from "@langwatch/task";

import {
  GOOSE_INHERITED_VARIABLES,
  readClickHouseWaitSeconds,
  runMigrations,
  waitForClickHouse,
} from "./goose.migration-runner.ts";
import {
  assertManagedServersAdministered,
  provisionManagedAppUser,
} from "./managed-server.app-user.ts";
import { HOT_DAYS_VARIABLES, reconcileTTL } from "./ttl.reconciler.ts";

const logger = createLogger("langwatch:task:clickhouse-migrate");

export type ClickHouseMigrationEndpoint = {
  organizationId?: string;
  /** What the task signs in with: the server's administrator where one is set, else the route. */
  url: string;
  /** The app's own URL on a server with an administrator, whose user the task makes. */
  appUrl?: string;
  /** The administrator's variable a managed server has none of: its route must be one itself. */
  adminVariable?: string;
  /** From `CLICKHOUSE_SERVER_KIND__<label>__<orgId>`; absent is a self-run server. */
  serverKind?: ClickHouseServerKind;
};

export type ClickHouseMigrationTaskConfig = {
  buildTime: boolean;
  sharedUrl?: string;
  privateEndpoints: readonly ClickHouseMigrationEndpoint[];
  settings?: ClickHouseMigrationSettings;
};

/** What every endpoint is migrated with, parsed from the task's input once. */
export type ClickHouseMigrationSettings = {
  clusterName?: string;
  coldStorageEnabled: boolean;
  hotDayOverrides: Readonly<Record<string, string | undefined>>;
  childEnvironment: Readonly<Record<string, string | undefined>>;
  /** `CLICKHOUSE_MIGRATE_WAIT_SECONDS`: unset waits the runner's default, `0` turns it off. */
  waitSeconds?: number;
  /** The server is a managed service: it names its own cluster and database paths. */
  managed?: boolean;
};

const NO_SETTINGS: ClickHouseMigrationSettings = {
  coldStorageEnabled: false,
  hotDayOverrides: {},
  childEnvironment: {},
};

/**
 * The environment's settings as one server takes them. `CLICKHOUSE_CLUSTER` and cold storage
 * describe self-run servers: a managed one has its own cluster, and its rows never leave its disks.
 */
export function clickHouseSettingsFor({
  settings = NO_SETTINGS,
  serverKind = "self-run",
}: {
  settings: ClickHouseMigrationSettings | undefined;
  serverKind: ClickHouseServerKind | undefined;
}): ClickHouseMigrationSettings {
  if (serverKind === "self-run") return settings;
  return {
    ...settings,
    clusterName: MANAGED_SERVER_CLUSTER,
    coldStorageEnabled: false,
    managed: true,
  };
}

/** Explicit task-local adapter over goose and TTL reconciliation. */
export class GooseClickHouseMigrationExecutor {
  async migrate({
    url,
    settings,
    managedTables,
  }: {
    url: string;
    settings: ClickHouseMigrationSettings;
    managedTables: readonly string[];
  }): Promise<void> {
    const { clusterName, coldStorageEnabled, hotDayOverrides, childEnvironment, waitSeconds } =
      settings;
    await runMigrations({
      connectionUrl: url,
      clusterName,
      managed: settings.managed,
      childEnvironment,
      waitSeconds,
      verbose: true,
    });
    await reconcileTTL({
      connectionUrl: url,
      clusterName,
      coldStorageEnabled,
      hotDayOverrides,
      managedTables,
      managed: settings.managed,
      verbose: true,
    });
  }

  /** The app's own user of a managed server, which can only read and write rows. */
  async provisionAppUser({ url, appUrl }: { url: string; appUrl: string }): Promise<void> {
    await provisionManagedAppUser({ adminUrl: url, appUrl });
  }

  async waitFor({
    url,
    settings,
  }: {
    url: string;
    settings: ClickHouseMigrationSettings;
  }): Promise<void> {
    await waitForClickHouse({ connectionUrl: url, waitSeconds: settings.waitSeconds });
  }
}

/**
 * Task-launcher entry for ClickHouse schema migration.
 * Config is resolved at catalogue construction time, not in run().
 */
export class ClickHouseMigrateTask extends Task {
  readonly name = "clickhouse-migrate";
  readonly description = "Applies ClickHouse schema migrations and reconciles table TTLs.";

  private readonly config: ClickHouseMigrationTaskConfig;
  private readonly executor: GooseClickHouseMigrationExecutor;
  private readonly lock: ClickHouseSchemaLock;
  private readonly managedTables: readonly string[];

  private constructor({
    config,
    executor,
    lock,
    managedTables,
  }: {
    config: ClickHouseMigrationTaskConfig;
    executor: GooseClickHouseMigrationExecutor;
    lock: ClickHouseSchemaLock;
    managedTables: readonly string[];
  }) {
    super();
    this.config = config;
    this.executor = executor;
    this.lock = lock;
    this.managedTables = managedTables;
  }

  static create({
    source,
    executor = new GooseClickHouseMigrationExecutor(),
    lock = ClickHouseSchemaLock.create(),
    managedTables = [],
  }: {
    source: Record<string, string | undefined>;
    /** The tables whose retention TTL the reconciler manages; supplied by the composition. */
    managedTables?: readonly string[];
    executor?: GooseClickHouseMigrationExecutor;
    /** The schema mutex this run takes. Constructed here to make the file
     * it contends for a task decision, not a shared client one. */
    lock?: ClickHouseSchemaLock;
  }): ClickHouseMigrateTask {
    return new ClickHouseMigrateTask({
      config: resolveClickHouseMigrationTaskConfig(source),
      executor,
      lock,
      managedTables,
    });
  }

  /** Test seam: construct directly from an already-resolved config. */
  static createFromConfig({
    config,
    executor = new GooseClickHouseMigrationExecutor(),
    lock = ClickHouseSchemaLock.create(),
    managedTables = [],
  }: {
    config: ClickHouseMigrationTaskConfig;
    executor?: GooseClickHouseMigrationExecutor;
    lock?: ClickHouseSchemaLock;
    managedTables?: readonly string[];
  }): ClickHouseMigrateTask {
    return new ClickHouseMigrateTask({ config, executor, lock, managedTables });
  }

  async run(_input: { args: readonly string[]; signal: AbortSignal }): Promise<void> {
    await this.execute();
  }

  async execute(): Promise<void> {
    if (this.config.buildTime) return;
    await assertManagedServersAdministered({ endpoints: this.config.privateEndpoints });

    // Wait for a booting ClickHouse before queueing on the lock, so a process
    // that is only waiting for the server never holds up the ones behind it.
    if (this.config.sharedUrl !== undefined) {
      await this.executor.waitFor({
        url: this.config.sharedUrl,
        settings: this.config.settings ?? NO_SETTINGS,
      });
    }

    // One process at a time owns the schema. Migration is not tenant-scoped —
    // it drops views and re-derives tables for every tenant at once — so a
    // second migrator overlapping this one reads and writes a schema partway
    // through being rebuilt, which surfaces as a wrong number rather than an
    // error and repairs itself moments later.
    const release = await this.lock.acquire();
    try {
      const migratedUrls = new Set<string>();
      if (this.config.sharedUrl !== undefined) {
        await this.migrateEndpoint({ url: this.config.sharedUrl }, migratedUrls);
      }
      for (const endpoint of this.config.privateEndpoints) {
        await this.migrateEndpoint(endpoint, migratedUrls);
        const { url, appUrl } = endpoint;
        if (appUrl !== undefined) await this.executor.provisionAppUser({ url, appUrl });
      }
    } finally {
      release();
    }
  }

  private async migrateEndpoint(
    endpoint: ClickHouseMigrationEndpoint,
    migratedUrls: Set<string>,
  ): Promise<void> {
    if (migratedUrls.has(endpoint.url)) {
      if (endpoint.organizationId !== undefined) {
        logger.info(
          { orgId: endpoint.organizationId },
          "Skipping private ClickHouse migration for an aliased endpoint",
        );
      }
      return;
    }
    migratedUrls.add(endpoint.url);

    if (endpoint.organizationId !== undefined) {
      logger.info(
        { orgId: endpoint.organizationId },
        "Running migrations on private ClickHouse instance",
      );
    }
    try {
      await this.executor.migrate({
        url: endpoint.url,
        settings: clickHouseSettingsFor({
          settings: this.config.settings,
          serverKind: endpoint.serverKind,
        }),
        managedTables: this.managedTables,
      });
    } catch (error) {
      if (endpoint.organizationId !== undefined) {
        logger.error(
          {
            orgId: endpoint.organizationId,
            error: error instanceof Error ? error.message : String(error),
          },
          "Failed to run migrations on private ClickHouse instance",
        );
      }
      throw error;
    }
  }
}

/**
 * Parses task-owned endpoint input, using parseRoutingTable to reach exactly the endpoints this
 * process would route a tenant to. Staged routes are left out: the upgrade runner and the other
 * live-only callers must not fail on a staged variable they never use.
 */
export function resolveClickHouseMigrationTaskConfig(
  source: Record<string, string | undefined>,
): ClickHouseMigrationTaskConfig {
  const privateEndpoints = endpointsOf({
    table: parseRoutingTable(source),
    prefix: PRIVATE_ROUTE_ENV_PREFIX,
    source,
  });
  // Most likely a typo, and the server it was meant for is then taken as self-run.
  for (const envVar of serverKindsWithoutRoute(source)) {
    logger.warn(
      { envVar },
      "A ClickHouse server kind names an organization with no live, staged or retired route",
    );
  }
  return {
    buildTime: source.BUILD_TIME !== undefined,
    ...(source.CLICKHOUSE_URL === undefined ? {} : { sharedUrl: source.CLICKHOUSE_URL }),
    privateEndpoints,
    settings: {
      ...(source.CLICKHOUSE_CLUSTER ? { clusterName: source.CLICKHOUSE_CLUSTER } : {}),
      coldStorageEnabled: source.CLICKHOUSE_COLD_STORAGE_ENABLED === "true",
      hotDayOverrides: pickDefined(source, HOT_DAYS_VARIABLES),
      childEnvironment: pickDefined(source, GOOSE_INHERITED_VARIABLES),
      waitSeconds: readClickHouseWaitSeconds(source.CLICKHOUSE_MIGRATE_WAIT_SECONDS),
    },
  };
}

/**
 * The staged routes, which nothing routes to: servers being filled before cut-over. LangWatchQL
 * provisioning reads them; the copy task migrates its own target. Throws when two staged variables
 * name one organization.
 */
export function resolveStagedClickHouseEndpoints(
  source: Record<string, string | undefined>,
): ClickHouseMigrationEndpoint[] {
  return endpointsOf({
    table: parseStagedRoutingTable(source),
    prefix: STAGED_ROUTE_ENV_PREFIX,
    source,
  });
}

/**
 * The shipped migrations and TTLs on one server, under the schema lock, with the settings the
 * environment states for every endpoint: how an organization copy readies its target.
 */
export async function migrateClickHouseEndpoint({
  url,
  appUrl,
  source,
  serverKind,
  executor = new GooseClickHouseMigrationExecutor(),
  lock = ClickHouseSchemaLock.create(),
}: {
  url: string;
  /** The app's own URL where `url` signs in as the server's administrator. */
  appUrl?: string;
  source: Record<string, string | undefined>;
  serverKind?: ClickHouseServerKind;
  executor?: GooseClickHouseMigrationExecutor;
  lock?: ClickHouseSchemaLock;
}): Promise<void> {
  const settings = clickHouseSettingsFor({
    settings: resolveClickHouseMigrationTaskConfig(source).settings,
    serverKind,
  });
  const release = await lock.acquire();
  try {
    await executor.migrate({ url, settings, managedTables: [] });
    if (appUrl !== undefined) await executor.provisionAppUser({ url, appUrl });
  } finally {
    release();
  }
}

/**
 * A family's usable endpoints, warning by name of each variable that was skipped or guessed.
 * Throws where an endpoint's server kind or administrator is unusable, before any is touched.
 */
function endpointsOf({
  table,
  prefix,
  source,
}: {
  table: RoutingTable;
  /** What the family's variables start with. */
  prefix: string;
  source: Record<string, string | undefined>;
}): ClickHouseMigrationEndpoint[] {
  for (const skipped of table.skipped) {
    logger.warn(
      { envVar: skipped.envVar, reason: skipped.reason },
      "Ignoring a malformed ClickHouse route variable",
    );
  }
  for (const guess of table.ambiguous) {
    logger.warn(
      { envVar: guess.envVar, organizationId: guess.organizationId },
      "A ClickHouse route variable was split by guess; rename it if that is not the intent",
    );
  }
  const parsed = parseServerKinds(source);
  return [...table.routes].map(([organizationId, route]) => {
    const serverKind = serverKindOf({ organizationId, parsed });
    const administered = administeredRouteOf({ organizationId, route, env: source });
    if (serverKind !== "managed") return { organizationId, ...administered };
    if (administered.appUrl !== undefined) return { organizationId, ...administered, serverKind };
    const variable = table.variables?.get(organizationId) ?? `${prefix}${organizationId}`;
    const adminVariable = privateRouteVariableOf({
      ...privateRouteNameOf({ prefix, variable }),
      prefix: ADMIN_ROUTE_ENV_PREFIX,
    });
    return { organizationId, ...administered, serverKind, adminVariable };
  });
}

function pickDefined(
  source: Record<string, string | undefined>,
  names: readonly string[],
): Record<string, string> {
  return Object.fromEntries(
    names.flatMap((name) => (source[name] === undefined ? [] : [[name, source[name]]])),
  );
}
