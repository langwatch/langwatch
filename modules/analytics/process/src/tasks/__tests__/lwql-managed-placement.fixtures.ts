/**
 * A placement of two organizations on a managed ClickHouse, with a third organization elsewhere,
 * over a real PostgreSQL that gives the placement a login of its own.
 */
import { vi } from "vitest";

import {
  createPlacementLogin,
  LOGIN_PASSWORD,
  ORG_A,
  ORG_B,
  provisioning,
  SCHEMA,
  type ScopeHarness,
  setPlacement,
  startScopeHarness,
} from "../../features/provisioning/services/__tests__/langwatch-ql-postgres-reader-scope.fixtures.ts";
import {
  type LangWatchQLClickHouseHarness,
  postgresAddressFromClickHouse,
  postgresTenantSeedStatements,
  startLangWatchQLClickHouse,
} from "../../langwatch-ql/__tests__/lwql-clickhouse-harness.ts";
import type { LwqlPostgresCredentials } from "../../repositories/langwatch-ql-provisioning.repository.ts";
import type { LwqlKeyMapMode } from "../../rules/lwql-private-key-map-mode.rules.ts";
import type { LwqlPrivateReader } from "../../rules/lwql-private-reader.rules.ts";
import { LangWatchQLCapabilityService } from "../../services/langwatch-ql-capability.service.ts";
import { convergeManaged, dropManagedReader } from "./lwql-managed-server.fixtures.ts";

/** A project of the organization that is not on the placement. */
export const PROJECT_OUTSIDE = "tenant-outside";

/** The placement's server and database, not converged yet. */
export interface ManagedPlacement {
  readonly clickHouse: LangWatchQLClickHouseHarness;
  readonly scope: ScopeHarness;
  readonly database: string;
  /** The named collection that the upgrade keeps the login in. */
  readonly collection: string;
  readonly login: LwqlPostgresCredentials;
  /** The upgrade's step for this server; `null` runs it without the variable of the login. */
  converge(input: {
    keyMapMode: LwqlKeyMapMode;
    login?: LwqlPostgresCredentials | null;
  }): Promise<void>;
  /** The plain hash of a project's key, as PostgreSQL holds the key now. */
  hashOf(project: string): Promise<string>;
  /** The project's key itself, as PostgreSQL holds it now. */
  keyOf(project: string): Promise<string>;
  stop(): Promise<void>;
}

export async function startManagedPlacement({
  suite,
  placementId,
  loginRole,
  reader,
}: {
  suite: string;
  placementId: string;
  loginRole: string;
  reader: LwqlPrivateReader;
}): Promise<ManagedPlacement> {
  const clickHouse = await startLangWatchQLClickHouse({
    suite,
    facts: "migrated",
    server: "native-when-configured",
  });
  const scope = await startScopeHarness();
  const database = clickHouse.factDatabase;
  const collection = `lwql_postgres_${database}`;
  await dropManagedReader({ harness: clickHouse, reader });
  await clickHouse.dropNamedCollection(collection);
  await scope.applyAll([
    ...postgresTenantSeedStatements({ tenantId: PROJECT_OUTSIDE }),
    ...provisioning.postgresProjectKeysStatements({ schema: SCHEMA }),
  ]);
  await setPlacement({ harness: scope, organizationIds: [ORG_A, ORG_B], placementId });
  await createPlacementLogin({ harness: scope, login: loginRole, placementId });
  const login = {
    ...(await postgresAddressFromClickHouse({ harness: clickHouse, postgres: scope.postgres })),
    database: scope.postgres.container.getDatabase(),
    user: loginRole,
    password: LOGIN_PASSWORD,
  };
  const capability = LangWatchQLCapabilityService.create();
  const keyOf = (project: string) =>
    scope.admin(`SELECT "lwqlKey" FROM ${SCHEMA}."Project" WHERE id = '${project}'`);
  return {
    clickHouse,
    scope,
    database,
    collection,
    login,
    converge: ({ keyMapMode, login: postgresLogin = login }) =>
      convergeManaged({
        harness: clickHouse,
        organizationId: placementId,
        reader,
        keyMapMode,
        ...(postgresLogin === null ? {} : { postgresLogin }),
      }),
    keyOf,
    hashOf: async (project) => capability.tenantCapability({ secret: await keyOf(project) }),
    stop: async () => {
      await dropManagedReader({ harness: clickHouse, reader });
      await clickHouse.applyAsAdmin([`DROP DATABASE IF EXISTS ${database} SYNC`]);
      await clickHouse.dropNamedCollection(collection);
      await clickHouse.stop();
      await scope.stop();
    },
  };
}

/** Uses up every connection the login may have, until the returned release. */
export async function holdEveryConnection({
  placement,
  connections,
}: {
  placement: ManagedPlacement;
  connections: number;
}): Promise<{ inUse: () => Promise<number>; release: () => Promise<void> }> {
  const { scope, login } = placement;
  const inUse = async () =>
    Number(
      await scope.admin(`SELECT count(*) FROM pg_stat_activity WHERE usename = '${login.user}'`),
    );
  const waitFor = (count: number) =>
    vi.waitFor(
      async () => {
        const open = await inUse();
        if (open !== count) throw new Error(`${open} connections are open, not ${count}`);
      },
      { timeout: 10_000 },
    );
  await waitFor(0);
  await scope.applyAll([`ALTER ROLE ${login.user} CONNECTION LIMIT ${connections}`]);
  const holders = Promise.allSettled(
    Array.from({ length: connections }, () =>
      scope.runAs({ user: login.user, sql: "SELECT pg_sleep(120)" }),
    ),
  );
  await waitFor(connections);
  const release = async () => {
    await scope.applyAll([
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = '${login.user}'`,
    ]);
    await holders;
  };
  return { inUse, release };
}
