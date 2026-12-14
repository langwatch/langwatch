/**
 * A pushed organisation's private converge on a real ClickHouse 26.8 (ADR-200), in sql mode: a
 * local key map with no PostgreSQL behind it, and a server switched from postgres mode that keeps
 * its reader's row policies through the key map's CREATE OR REPLACE (plan risk R4).
 * @see specs/lwql/isolation.feature
 * @vitest-environment node
 */
import { type ClickHouseClient, ClickHouseLogLevel, createClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LWQL_PROJECT_KEYS_VIEW } from "../../features/provisioning/rules/lwql-scoped-view.rules.ts";
import {
  LOGIN_PASSWORD,
  ORG_A,
  provisioning,
  READER_A,
  SCHEMA,
  type ScopeHarness,
  startScopeHarness,
} from "../../features/provisioning/services/__tests__/langwatch-ql-postgres-reader-scope.fixtures.ts";
import { LWQL_RENDERED_NAMED_COLLECTION } from "../../features/provisioning/services/langwatch-ql-collection-binding.service.ts";
import {
  carryCapability,
  type LangWatchQLClickHouseHarness,
  removeNamedCollectionFile,
  selectRows,
  startLangWatchQLClickHouse,
  TENANT_A,
  TENANT_B,
  writeNamedCollectionFile,
} from "../../langwatch-ql/__tests__/lwql-clickhouse-harness.ts";
import { ClickHouseLangWatchQLProvisioningRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-provisioning.repository.ts";
import { LwqlPushedKeyMapClickHouseRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-pushed-key-map.repository.ts";
import type { LwqlKeyMapMode } from "../../rules/lwql-private-key-map-mode.rules.ts";
import { type LwqlPrivateReader, privateReaderOf } from "../../rules/lwql-private-reader.rules.ts";
import { readPrivateRoute } from "../../rules/lwql-private-route.rules.ts";
import { isKeyMapReplaced } from "../../rules/lwql-pushed-key-map-engine.rules.ts";
import { LangWatchQLAccessModelService } from "../../services/langwatch-ql-access-model.service.ts";
import { LangWatchQLCapabilityService } from "../../services/langwatch-ql-capability.service.ts";
import { LWQL_CONNECTION_DEFAULTS } from "../../services/langwatch-ql-connection.service.ts";
import { privatePlanOf, readPushedKeyMapTable } from "../lwql-private-targets.task.ts";
import { convergeLwqlPrivateRepository, type LwqlConvergencePlan } from "../lwql-provision.task.ts";

const accessModel = LangWatchQLAccessModelService.create();
const lwqlCapability = LangWatchQLCapabilityService.create();

const TENANT_SETTING = LWQL_CONNECTION_DEFAULTS.tenantSetting;
const KEY_PEPPER = "lwql-provision-pushed-test-pepper";
/** The source table the reader's reads go through; both seeded tenants have rows in it. */
const SOURCE_TABLE = "trace_summaries";

type TenantCount = { TenantId: string; rows: number };
type PolicedObject = { object: string; name: string };

/** The shared run's plan in sql mode, re-aimed by `privatePlanOf`; never converged itself. */
function sharedPlan(): LwqlConvergencePlan {
  return {
    request: {
      requested: true,
      complete: true,
      connection: {
        url: "http://shared.invalid:8123",
        username: LWQL_CONNECTION_DEFAULTS.restrictedUser,
        password: "fake-shared-reader-password",
        database: "langwatch",
        tenantSetting: TENANT_SETTING,
      },
      postgresReaderPassword: "fake-shared-postgres-password",
      endpoint: { host: "shared.invalid", port: 5432, database: "langwatch" },
    },
    names: {
      database: "langwatch",
      restrictedUser: LWQL_CONNECTION_DEFAULTS.restrictedUser,
      settingsProfile: "lwql_restricted",
      keyMapTable: "lwql_api_key_tenant_map",
      tenantSetting: TENANT_SETTING,
    },
    sourceDatabase: () => "langwatch",
    schema: SCHEMA,
    settings: { LWQL_ACCESS_MODEL_MODE: "sql" },
    openRepository: () => {
      throw new Error("the shared server is not converged by this suite");
    },
  };
}

/** The private upgrade's plan for one organisation's route to `database` on the harness. */
function planFor({
  harness,
  database,
  organizationId,
  keyMapMode,
}: {
  harness: LangWatchQLClickHouseHarness;
  database: string;
  organizationId: string;
  keyMapMode: LwqlKeyMapMode;
}): LwqlConvergencePlan {
  const url = new URL(harness.container.getConnectionUrl());
  url.pathname = `/${database}`;
  const read = readPrivateRoute({ url: url.toString() });
  if ("refusal" in read) throw new Error(`the private route is refused: ${read.refusal}`);
  return privatePlanOf({
    shared: sharedPlan(),
    endpoint: { organizationId, url: url.toString() },
    address: read.route,
    reader: privateReaderOf({ organizationId, keyPepper: KEY_PEPPER }),
    keyMapMode,
  });
}

async function converge(plan: LwqlConvergencePlan): Promise<void> {
  const repository = plan.openRepository();
  try {
    await convergeLwqlPrivateRepository({ repository, plan });
  } finally {
    await repository.close();
  }
}

/** The reconcile's own write: organisation-bound rows through the pushed repository. */
async function pushRows({
  harness,
  database,
  organizationId,
}: {
  harness: LangWatchQLClickHouseHarness;
  database: string;
  organizationId: string;
}): Promise<void> {
  const { statements, close } = ClickHouseLangWatchQLProvisioningRepository.openStatements({
    url: harness.container.getConnectionUrl(),
  });
  try {
    await LwqlPushedKeyMapClickHouseRepository.create({ statements }).insertRows({
      database,
      rows: [TENANT_A, TENANT_B].map((tenant) => ({
        KeyHash: lwqlCapability.organisationBoundCapability({
          organizationId,
          secret: tenant.rawSecret,
        }),
        TenantId: tenant.tenantId,
      })),
    });
  } finally {
    await close();
  }
}

async function engineOf({
  harness,
  database,
  table,
}: {
  harness: LangWatchQLClickHouseHarness;
  database: string;
  table: string;
}): Promise<string | undefined> {
  const [row] = await selectRows<{ engine: string }>(
    harness.admin,
    `SELECT engine FROM system.tables WHERE database = '${database}' AND name = '${table}'`,
  );
  return row?.engine;
}

async function keyMapRowCount({
  harness,
  database,
}: {
  harness: LangWatchQLClickHouseHarness;
  database: string;
}): Promise<number> {
  const [row] = await selectRows<{ n: string | number }>(
    harness.admin,
    `SELECT count() AS n FROM ${database}.${LWQL_PROJECT_KEYS_VIEW}`,
  );
  return Number(row?.n ?? 0);
}

/** Each row policy applying to the reader, by the object it polices and its name. */
async function policiesOf({
  harness,
  reader,
}: {
  harness: LangWatchQLClickHouseHarness;
  reader: string;
}): Promise<PolicedObject[]> {
  return selectRows<PolicedObject>(
    harness.admin,
    `SELECT concat(database, '.', table) AS object, short_name AS name FROM system.row_policies ` +
      `WHERE has(apply_to_list, '${reader}') ORDER BY object, name`,
  );
}

/** A reader left by an earlier run on a reused server, dropped so this run creates its own. */
async function dropReader({
  harness,
  reader,
}: {
  harness: LangWatchQLClickHouseHarness;
  reader: LwqlPrivateReader;
}): Promise<void> {
  const policies = await selectRows<{ short_name: string; database: string; table: string }>(
    harness.admin,
    `SELECT short_name, database, table FROM system.row_policies ` +
      `WHERE has(apply_to_list, '${reader.username}')`,
  );
  await harness.applyAsAdmin([
    ...policies.map(
      (policy) =>
        `DROP ROW POLICY IF EXISTS ${policy.short_name} ON ${policy.database}.${policy.table}`,
    ),
    `DROP USER IF EXISTS ${reader.username}`,
    `DROP SETTINGS PROFILE IF EXISTS ${reader.settingsProfile}`,
  ]);
}

/** Rows per tenant in the source table, as the reader carrying project A's bound hash sees them. */
async function readerCounts({
  harness,
  database,
  reader,
  organizationId,
  opened,
}: {
  harness: LangWatchQLClickHouseHarness;
  database: string;
  reader: LwqlPrivateReader;
  organizationId: string;
  opened: ClickHouseClient[];
}): Promise<TenantCount[]> {
  const client = createClient({
    url: harness.container.getHttpUrl(),
    username: reader.username,
    password: reader.password,
    log: { level: ClickHouseLogLevel.OFF },
  });
  opened.push(client);
  carryCapability({
    client,
    setting: TENANT_SETTING,
    capability: lwqlCapability.organisationBoundCapability({
      organizationId,
      secret: TENANT_A.rawSecret,
    }),
    projectIds: [TENANT_A.tenantId],
  });
  const rows = await selectRows<{ TenantId: string; n: string | number }>(
    client,
    `SELECT TenantId, count() AS n FROM ${database}.${SOURCE_TABLE} GROUP BY TenantId ORDER BY TenantId`,
  );
  return rows.map((row) => ({ TenantId: row.TenantId, rows: Number(row.n) }));
}

async function seededCount({
  harness,
  database,
}: {
  harness: LangWatchQLClickHouseHarness;
  database: string;
}): Promise<number> {
  const [row] = await selectRows<{ n: string | number }>(
    harness.admin,
    `SELECT count() AS n FROM ${database}.${SOURCE_TABLE} WHERE TenantId = '${TENANT_A.tenantId}'`,
  );
  const count = Number(row?.n ?? 0);
  expect(count, `${SOURCE_TABLE} holds no ${TENANT_A.tenantId} rows`).toBeGreaterThan(0);
  return count;
}

describe("given a pushed organisation's single-host server on an Atomic database, with no PostgreSQL", () => {
  const organizationId = "org-pushed-fresh";
  const reader = privateReaderOf({ organizationId, keyPepper: KEY_PEPPER });
  const opened: ClickHouseClient[] = [];
  let harness: LangWatchQLClickHouseHarness;
  let database: string;
  let outcome: unknown;

  beforeAll(async () => {
    harness = await startLangWatchQLClickHouse({
      suite: "provision_pushed",
      facts: "migrated",
      extraConfigFiles: [
        {
          name: "lwql-provision-pushed-suite.xml",
          target: "/etc/clickhouse-server/config.d/zz-lwql-provision-pushed-suite.xml",
          contents: "<clickhouse></clickhouse>\n",
        },
      ],
    });
    database = harness.factDatabase;
    await dropReader({ harness, reader });
    await harness.applyAsAdmin([`DROP TABLE IF EXISTS ${database}.${LWQL_PROJECT_KEYS_VIEW} SYNC`]);
    const plan = planFor({ harness, database, organizationId, keyMapMode: "pushed" });
    outcome = await converge(plan).then(
      () => "converged",
      (error: unknown) => error,
    );
    await pushRows({ harness, database, organizationId });
  }, 600_000);

  afterAll(async () => {
    await Promise.all(opened.map((client) => client.close()));
    if (harness) await dropReader({ harness, reader });
    await harness?.stop();
  });

  /** @scenario "The upgrade provisions a pushed server on a non-Replicated database that cannot reach LangWatch's PostgreSQL" */
  it("converges with no lwql_postgres collection and no path to PostgreSQL", async () => {
    const [databaseRow] = await selectRows<{ engine: string }>(
      harness.admin,
      `SELECT engine FROM system.databases WHERE name = '${database}'`,
    );

    expect(databaseRow?.engine).toBe("Atomic");
    expect(outcome).toBe("converged");
  });

  /** @scenario "The upgrade provisions a pushed server on a non-Replicated database that cannot reach LangWatch's PostgreSQL" */
  it("creates lwql_project_keys as a MergeTree and no PostgreSQL-engine table", async () => {
    const postgresTables = await selectRows<{ name: string }>(
      harness.admin,
      `SELECT name FROM system.tables WHERE database = '${database}' AND engine = 'PostgreSQL'`,
    );

    expect(await engineOf({ harness, database, table: LWQL_PROJECT_KEYS_VIEW })).toBe("MergeTree");
    expect(postgresTables).toEqual([]);
  });

  /** @scenario "The upgrade provisions a pushed server on a non-Replicated database that cannot reach LangWatch's PostgreSQL" */
  it("lets the reader read its own tenant's rows and none of a second project's once rows are pushed", async () => {
    const own = await seededCount({ harness, database });

    expect(await readerCounts({ harness, database, reader, organizationId, opened })).toEqual([
      { TenantId: TENANT_A.tenantId, rows: own },
    ]);
  });

  /** @scenario "The upgrade provisions a pushed server on a non-Replicated database that cannot reach LangWatch's PostgreSQL" */
  it("keeps every pushed row when the upgrade converges the server again", async () => {
    const before = await keyMapRowCount({ harness, database });

    await converge(planFor({ harness, database, organizationId, keyMapMode: "pushed" }));

    expect(before).toBe(2);
    expect(await keyMapRowCount({ harness, database })).toBe(before);
  });
});

describe("given a server converged in postgres mode, then switched to pushed", () => {
  const organizationId = ORG_A;
  const reader = privateReaderOf({ organizationId, keyPepper: KEY_PEPPER });
  const opened: ClickHouseClient[] = [];
  let harness: LangWatchQLClickHouseHarness;
  let scope: ScopeHarness;
  let database: string;
  let engineBefore: string | undefined;
  let policiesBefore: PolicedObject[];
  let policiesAfterReplaceAlone: PolicedObject[];
  let engineBeforeSwitch: string | undefined;

  beforeAll(async () => {
    const [clickHouseStart, scopeStart] = await Promise.allSettled([
      startLangWatchQLClickHouse({
        suite: "provision_pushed_switch",
        facts: "migrated",
        extraConfigFiles: [
          {
            name: "lwql-provision-pushed-switch-suite.xml",
            target: "/etc/clickhouse-server/config.d/zz-lwql-provision-pushed-switch-suite.xml",
            contents: "<clickhouse></clickhouse>\n",
          },
        ],
      }),
      startScopeHarness(),
    ]);
    // Each started harness is kept, so afterAll stops it even when the other failed to start.
    if (clickHouseStart.status === "fulfilled") harness = clickHouseStart.value;
    if (scopeStart.status === "fulfilled") scope = scopeStart.value;
    const failedStart = [clickHouseStart, scopeStart].find(
      (started): started is PromiseRejectedResult => started.status === "rejected",
    );
    if (failedStart) throw failedStart.reason;
    database = harness.factDatabase;
    await scope.applyAll(provisioning.postgresProjectKeysStatements({ schema: SCHEMA }));
    await dropReader({ harness, reader });
    await writeNamedCollectionFile({
      harness,
      collection: LWQL_RENDERED_NAMED_COLLECTION,
      values: {
        host: scope.postgres.container.getIpAddress("bridge"),
        port: 5432,
        database: scope.postgres.container.getDatabase(),
        user: READER_A,
        password: LOGIN_PASSWORD,
      },
    });
    await converge(planFor({ harness, database, organizationId, keyMapMode: "postgres" }));
    engineBefore = await engineOf({ harness, database, table: LWQL_PROJECT_KEYS_VIEW });
    policiesBefore = await policiesOf({ harness, reader: reader.username });

    // R4 alone: the converge's key-map step, without the statements that restate the policies.
    const pushed = planFor({ harness, database, organizationId, keyMapMode: "pushed" });
    const repository = pushed.openRepository();
    try {
      const table = await readPushedKeyMapTable({ repository, names: pushed.names });
      await repository.runStatements({
        statements: [
          accessModel.keyMapTableStatement({
            names: pushed.names,
            sourceDatabase: database,
            databaseEngine: table.databaseEngine,
            replace: isKeyMapReplaced(table),
          }),
        ],
      });
    } finally {
      await repository.close();
    }
    policiesAfterReplaceAlone = await policiesOf({ harness, reader: reader.username });

    // Back to the PostgreSQL-engine key map, so the pushed converge itself makes the switch.
    await converge(planFor({ harness, database, organizationId, keyMapMode: "postgres" }));
    engineBeforeSwitch = await engineOf({ harness, database, table: LWQL_PROJECT_KEYS_VIEW });
    await converge(pushed);
    await pushRows({ harness, database, organizationId });
  }, 600_000);

  afterAll(async () => {
    await Promise.all(opened.map((client) => client.close()));
    if (harness) {
      await dropReader({ harness, reader });
      // A reused server reloads engine tables at restart; one without its collection never loads.
      await harness.applyAsAdmin([`DROP DATABASE IF EXISTS ${database}`]);
      await removeNamedCollectionFile({ harness, collection: LWQL_RENDERED_NAMED_COLLECTION });
    }
    await harness?.stop();
    await scope?.stop();
  });

  /** @scenario "A server switched from postgres to pushed gets a local key map with its policies intact" */
  it("starts from a PostgreSQL-engine key map carrying the reader's self-policy", () => {
    expect(engineBefore).toBe("PostgreSQL");
    expect(policiesBefore).toContainEqual({
      object: `${database}.${LWQL_PROJECT_KEYS_VIEW}`,
      name: accessModel.keyMapPolicyName(LWQL_PROJECT_KEYS_VIEW),
    });
  });

  /** @scenario "A server switched from postgres to pushed gets a local key map with its policies intact" */
  it("keeps every row policy through the key map's CREATE OR REPLACE alone", () => {
    expect(policiesAfterReplaceAlone).toEqual(policiesBefore);
  });

  /** @scenario "A server switched from postgres to pushed gets a local key map with its policies intact" */
  it("replaces the PostgreSQL-engine key map with a MergeTree when the upgrade converges it as pushed", async () => {
    expect(engineBeforeSwitch).toBe("PostgreSQL");
    expect(await engineOf({ harness, database, table: LWQL_PROJECT_KEYS_VIEW })).toBe("MergeTree");
  });

  /** @scenario "A server switched from postgres to pushed gets a local key map with its policies intact" */
  it("still lists the reader's self-policy and every tenant policy after the converge", async () => {
    expect(await policiesOf({ harness, reader: reader.username })).toEqual(policiesBefore);
  });

  /** @scenario "A server switched from postgres to pushed gets a local key map with its policies intact" */
  it("lets the reader read its own tenant's rows and none of a second project's", async () => {
    const own = await seededCount({ harness, database });

    expect(await readerCounts({ harness, database, reader, organizationId, opened })).toEqual([
      { TenantId: TENANT_A.tenantId, rows: own },
    ]);
  });
});
