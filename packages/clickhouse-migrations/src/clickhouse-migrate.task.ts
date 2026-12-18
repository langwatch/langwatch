import {
  ClickHouseSchemaLock,
  parseRoutingTable,
  parseStagedRoutingTable,
  type RoutingTable,
} from "@langwatch/clickhouse-client";
import { createLogger } from "@langwatch/observability";
import { Task } from "@langwatch/task";

import {
  GOOSE_INHERITED_VARIABLES,
  readClickHouseWaitSeconds,
  runMigrations,
  waitForClickHouse,
} from "./goose.migration-runner.ts";
import { HOT_DAYS_VARIABLES, reconcileTTL } from "./ttl.reconciler.ts";

const logger = createLogger("langwatch:task:clickhouse-migrate");

export type ClickHouseMigrationEndpoint = {
  organizationId?: string;
  url: string;
};

export type ClickHouseMigrationTaskConfig = {
  buildTime: boolean;
  sharedUrl?: string;
  privateEndpoints: readonly ClickHouseMigrationEndpoint[];
  /** `CLICKHOUSE_STAGED_URL__<label>__<orgId>`: migrated and provisioned, never routed. */
  stagedEndpoints?: readonly ClickHouseMigrationEndpoint[];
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
};

const NO_SETTINGS: ClickHouseMigrationSettings = {
  coldStorageEnabled: false,
  hotDayOverrides: {},
  childEnvironment: {},
};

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
      verbose: true,
    });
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
    const stagedEndpoints = resolveStagedClickHouseEndpoints(source);
    return new ClickHouseMigrateTask({
      config: {
        ...resolveClickHouseMigrationTaskConfig(source),
        ...(stagedEndpoints.length > 0 ? { stagedEndpoints } : {}),
      },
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
      const endpoints = [...this.config.privateEndpoints, ...(this.config.stagedEndpoints ?? [])];
      for (const endpoint of endpoints) {
        await this.migrateEndpoint(endpoint, migratedUrls);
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
        settings: this.config.settings ?? NO_SETTINGS,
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
  const privateEndpoints = endpointsOf(parseRoutingTable(source));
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
 * The staged routes, which nothing routes to: servers being filled before cut-over. Throws when
 * two staged variables name one organization.
 */
export function resolveStagedClickHouseEndpoints(
  source: Record<string, string | undefined>,
): ClickHouseMigrationEndpoint[] {
  return endpointsOf(parseStagedRoutingTable(source));
}

/**
 * The shipped migrations and TTLs on one server, under the schema lock, with the settings the
 * environment states for every endpoint: how an organization copy readies its target.
 */
export async function migrateClickHouseEndpoint({
  url,
  source,
  executor = new GooseClickHouseMigrationExecutor(),
  lock = ClickHouseSchemaLock.create(),
}: {
  url: string;
  source: Record<string, string | undefined>;
  executor?: GooseClickHouseMigrationExecutor;
  lock?: ClickHouseSchemaLock;
}): Promise<void> {
  const settings = resolveClickHouseMigrationTaskConfig(source).settings ?? NO_SETTINGS;
  const release = await lock.acquire();
  try {
    await executor.migrate({ url, settings, managedTables: [] });
  } finally {
    release();
  }
}

/** A family's usable endpoints, warning by name of each variable that was skipped or guessed. */
function endpointsOf(table: RoutingTable): ClickHouseMigrationEndpoint[] {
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
  return [...table.routes].map(([organizationId, url]) => ({ organizationId, url }));
}

function pickDefined(
  source: Record<string, string | undefined>,
  names: readonly string[],
): Record<string, string> {
  return Object.fromEntries(
    names.flatMap((name) => (source[name] === undefined ? [] : [[name, source[name]]])),
  );
}
