/** A LangWatch process over a managed placement, a project made while it runs, and its key rows. */
import { ClickHouseLogLevel, createClient } from "@clickhouse/client";
import { managedAppWriteRoleOf, provisionManagedAppUser } from "@langwatch/clickhouse-migrations";

import {
  ORG_A,
  PROJECT_A,
  SCHEMA,
} from "../../features/provisioning/services/__tests__/langwatch-ql-postgres-reader-scope.fixtures.ts";
import { selectRows } from "../../langwatch-ql/__tests__/lwql-clickhouse-harness.ts";
import { ClickHouseLangWatchQLExecutorRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-executor.repository.ts";
import { LwqlLocalKeyMapClickHouseRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-local-key-map.repository.ts";
import { ClickHouseLangWatchQLProvisioningRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-provisioning.repository.ts";
import { RoutedLangWatchQLExecutorRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-routed-executor.repository.ts";
import { LWQL_LOCAL_KEY_MAP_TABLE } from "../../rules/lwql-local-key-map.rules.ts";
import type { LwqlKeyMapMode } from "../../rules/lwql-private-key-map-mode.rules.ts";
import type { LwqlPrivateReader } from "../../rules/lwql-private-reader.rules.ts";
import { LwqlLocalKeyMapService } from "../../services/langwatch-ql-local-key-map.service.ts";
import { LangWatchQLPrivateAccessModelProbeService } from "../../services/langwatch-ql-private-access-model-probe.service.ts";
import type { ManagedPlacement } from "./lwql-managed-placement.fixtures.ts";

/** The router of one process: its own executors and its own memory of what it copied. */
export function routerOfOneProcess({
  placementId,
  reader,
  keyMapMode,
  url,
}: {
  placementId: string;
  reader: LwqlPrivateReader;
  keyMapMode: LwqlKeyMapMode;
  /** The route, whose user copies the key rows as in production. */
  url: string;
}): RoutedLangWatchQLExecutorRepository {
  return RoutedLangWatchQLExecutorRepository.create({
    connection: {
      url: "http://shared.invalid:8123",
      username: "shared",
      password: "shared",
      database: "langwatch",
      tenantSetting: "custom_api_key_hash",
    },
    route: () => Promise.resolve({ kind: "private", organizationId: placementId, url }),
    createExecutor: (input) => ClickHouseLangWatchQLExecutorRepository.create(input),
    privateReader: () => reader,
    keyMapModeOf: () => ({ kind: "mode", mode: keyMapMode }),
    serverKindOf: () => "managed",
    localKeyMap: LwqlLocalKeyMapService.create({
      openRepository: ({ url: server }) => {
        const { statements, close } = ClickHouseLangWatchQLProvisioningRepository.openStatements({
          url: server,
        });
        return { repository: LwqlLocalKeyMapClickHouseRepository.create({ statements }), close };
      },
    }),
  });
}

/** What a process of that mode finds when it checks the server for the first organization. */
export function probeServer({
  placement,
  router,
  keyMapMode,
}: {
  placement: ManagedPlacement;
  router: RoutedLangWatchQLExecutorRepository;
  keyMapMode: LwqlKeyMapMode;
}): Promise<string> {
  return LangWatchQLPrivateAccessModelProbeService.create({
    router,
    keyMapModeOf: () => ({ kind: "mode", mode: keyMapMode }),
    projects: {
      findLwqlKeysByOrganization: async () => [
        { id: PROJECT_A, lwqlKey: await placement.keyOf(PROJECT_A) },
      ],
      findOrganizationIds: () => Promise.resolve([]),
    },
  }).probe({ projectIds: [PROJECT_A], organizationId: ORG_A });
}

/** PostgreSQL refuses the server's login while `read` runs. */
export async function withLoginRefused({
  placement: { scope, login },
  read,
}: {
  placement: ManagedPlacement;
  read: () => Promise<void>;
}): Promise<void> {
  await scope.applyAll([`ALTER ROLE ${login.user} NOLOGIN`]);
  try {
    await read();
  } finally {
    await scope.applyAll([`ALTER ROLE ${login.user} LOGIN`]);
  }
}

/** What the reader sees in a key map in a query that carries no key's hash. */
export async function rowsWithoutHash({
  placement: { clickHouse, database },
  reader,
  table,
}: {
  placement: ManagedPlacement;
  reader: LwqlPrivateReader;
  table: string;
}): Promise<unknown[]> {
  const client = createClient({
    url: clickHouse.httpUrl,
    username: reader.username,
    password: reader.password,
    log: { level: ClickHouseLogLevel.OFF },
  });
  try {
    return await selectRows(client, `SELECT TenantId FROM ${database}.${table}`);
  } finally {
    await client.close();
  }
}

/** The project's rows that count in the local key map. */
export function localKeyRowsOf({
  placement: { clickHouse, database },
  project,
}: {
  placement: ManagedPlacement;
  project: string;
}): Promise<{ KeyHash: string }[]> {
  return selectRows<{ KeyHash: string }>(
    clickHouse.admin,
    `SELECT KeyHash FROM ${database}.${LWQL_LOCAL_KEY_MAP_TABLE} FINAL ` +
      `WHERE TenantId = '${project}'`,
  );
}

export async function projectsInLocalKeyMap({
  placement: { clickHouse, database },
}: {
  placement: ManagedPlacement;
}): Promise<string[]> {
  const rows = await selectRows<{ TenantId: string }>(
    clickHouse.admin,
    `SELECT TenantId FROM ${database}.${LWQL_LOCAL_KEY_MAP_TABLE} FINAL ORDER BY TenantId`,
  );
  return rows.map(({ TenantId }) => TenantId);
}

/** The route of the app's own user, with the rights the upgrade gives it and no other. */
export async function startAppUser({
  placement: { clickHouse, database },
}: {
  placement: ManagedPlacement;
}): Promise<{ url: string; drop: () => Promise<void> }> {
  const admin = new URL(clickHouse.connectionUrl);
  admin.pathname = `/${database}`;
  const app = new URL(admin);
  app.username = `app_${database}`;
  app.password = "app-of-the-local-keys-suite";
  const role = managedAppWriteRoleOf({ user: app.username });
  const drop = () =>
    clickHouse.applyAsAdmin([`DROP USER IF EXISTS ${app.username}`, `DROP ROLE IF EXISTS ${role}`]);
  await drop();
  await provisionManagedAppUser({ adminUrl: admin.toString(), appUrl: app.toString() });
  return { url: app.toString(), drop };
}

/** A project of the first organization with its traces, made after the upgrade ran. */
export async function addProject({
  placement: { clickHouse, scope, database },
  id,
}: {
  placement: ManagedPlacement;
  id: string;
}): Promise<void> {
  const own = JSON.stringify({ id, slug: id, apiKey: `api-${id}`, lwqlKey: `lwql-key-${id}` });
  await scope.applyAll([
    `INSERT INTO ${SCHEMA}."Project" SELECT (jsonb_populate_record(p, '${own}'::jsonb)).* ` +
      `FROM ${SCHEMA}."Project" p WHERE id = '${PROJECT_A}'`,
  ]);
  await clickHouse.applyAsAdmin([
    `INSERT INTO ${database}.trace_summaries SELECT * REPLACE ('${id}' AS TenantId) ` +
      `FROM ${database}.trace_summaries AS source WHERE source.TenantId = '${PROJECT_A}'`,
  ]);
}
