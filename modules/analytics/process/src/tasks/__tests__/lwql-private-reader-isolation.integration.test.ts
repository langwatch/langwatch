/**
 * The private reader on a real ClickHouse (ADR-200), loaded from the users.d file the render task
 * writes, over the private upgrade's views and one organisation's scoped keys over lwql_postgres.
 * @see specs/lwql/isolation.feature
 * @vitest-environment node
 */
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { type ClickHouseClient, ClickHouseLogLevel, createClient } from "@clickhouse/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  LWQL_PROJECT_KEYS_VIEW,
  LWQL_SCOPED_SCHEMA,
} from "../../features/provisioning/rules/lwql-scoped-view.rules.ts";
import {
  LOGIN_PASSWORD,
  ORG_A,
  PROJECT_A,
  PROJECT_B,
  provisioning,
  q,
  READER_A,
  READER_B,
  SCHEMA,
  type ScopeHarness,
  startScopeHarness,
} from "../../features/provisioning/services/__tests__/langwatch-ql-postgres-reader-scope.fixtures.ts";
import { LWQL_RENDERED_NAMED_COLLECTION } from "../../features/provisioning/services/langwatch-ql-collection-binding.service.ts";
import {
  carryCapability,
  CLICKHOUSE_ERROR_CODE,
  expectClickHouseError,
  type LangWatchQLClickHouseHarness,
  recordSeedControl,
  removeNamedCollectionFile,
  selectRows,
  startLangWatchQLClickHouse,
  TENANT_A,
  UNMAPPED_KEY_HASH,
  writeNamedCollectionFile,
  requireContainer,
} from "../../langwatch-ql/__tests__/lwql-clickhouse-harness.ts";
import { readPrivateRoute } from "../../rules/lwql-private-route.rules.ts";
import {
  LangWatchQLAccessModelDefinitionService,
  type LwqlAccessModelDefinition,
} from "../../services/langwatch-ql-access-model-definition.service.ts";
import { LangWatchQLCapabilityService } from "../../services/langwatch-ql-capability.service.ts";
import { LWQL_CONNECTION_DEFAULTS } from "../../services/langwatch-ql-connection.service.ts";
import { privatePlanOf } from "../lwql-private-targets.task.ts";
import { convergeLwqlPrivateRepository, type LwqlConvergencePlan } from "../lwql-provision.task.ts";
import {
  LWQL_RENDER_PRIVATE_READER_PASSWORD_SHA256,
  lwqlPrivateAccessModelDefinitionFromSource,
  writeLwqlAccessConfig,
} from "../lwql-render-access-config.task.ts";

const accessModelDefinition = LangWatchQLAccessModelDefinitionService.create();
const lwqlCapability = LangWatchQLCapabilityService.create();

const TENANT_SETTING = LWQL_CONNECTION_DEFAULTS.tenantSetting;
/** The instance's own reader password; only its sha256 reaches the definition, as from infra. */
const READER_PASSWORD = "lwql-private-reader-test-password-0123456789";
/** The source table every read below goes through; both tenants have rows in it. */
const SOURCE_TABLE = "trace_summaries";
/** The catalogue view over it, the shape a LangWatchQL query reads. */
const VIEW = "traces";
/** A view the admin creates after the grants, so the reader was never granted it. */
const UNGRANTED_VIEW = "lwql_private_reader_ungranted_probe";
/** What the infra validate check refuses to find among a private reader's grants. */
const FORBIDDEN_GRANTS = ["ALL", "INSERT", "POSTGRES", "SOURCES", "NAMED COLLECTION"];

/**
 * lwql_postgres and the reader are server-global, and suites share a reused server: this file's
 * own digest gives the suite a server of its own.
 */
const OWN_SERVER_CONFIG = {
  name: "lwql-private-reader-suite.xml",
  target: "/etc/clickhouse-server/config.d/zz-lwql-private-reader-suite.xml",
  contents: "<clickhouse></clickhouse>\n",
};

const sha256Hex = (value: string): string => createHash("sha256").update(value).digest("hex");

/** Where the server's config lives; the render task's paths are relative to it. */
const CLICKHOUSE_CONFIG_DIRECTORY = "/etc/clickhouse-server";
/** How long a reload may take to show in the system tables before the suite gives up. */
const RELOAD_TIMEOUT_MS = 30_000;

/** The render task's own users.d output for `source`, as written to disk. */
async function renderedUsersFile(
  source: Record<string, string | undefined>,
): Promise<{ target: string; contents: string }> {
  const outDir = await mkdtemp(join(tmpdir(), "lwql-private-reader-render-"));
  try {
    const { files } = await writeLwqlAccessConfig({ outDir, source });
    const usersFiles = files.filter((rendered) => rendered.relativePath.startsWith("users.d/"));
    const [file] = usersFiles;
    if (usersFiles.length !== 1 || !file) {
      throw new Error(`the private render wrote ${usersFiles.length} users.d files, not one`);
    }
    return {
      target: `${CLICKHOUSE_CONFIG_DIRECTORY}/${file.relativePath}`,
      contents: await readFile(join(outDir, file.relativePath), "utf8"),
    };
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}

/**
 * Puts `contents` at `target` and reloads, as infra mounting users.d and the server picking it up.
 * World-readable here: the server runs as its own user, not the test's.
 */
async function mountConfigFile({
  harness,
  target,
  contents,
}: {
  harness: LangWatchQLClickHouseHarness;
  target: string;
  contents: string;
}): Promise<void> {
  await requireContainer(harness).copyContentToContainer([
    { content: contents, target, mode: 0o644 },
  ]);
  await harness.applyAsAdmin(["SYSTEM RELOAD CONFIG", "SYSTEM RELOAD USERS"]);
}

async function unmountConfigFile({
  harness,
  target,
}: {
  harness: LangWatchQLClickHouseHarness;
  target: string;
}): Promise<void> {
  await requireContainer(harness).exec(["rm", "-f", target]);
  await harness.applyAsAdmin(["SYSTEM RELOAD CONFIG", "SYSTEM RELOAD USERS"]);
}

/** Polls until `loaded` holds, naming `what` the server has not picked up when it times out. */
async function waitForReload({
  loaded,
  what,
}: {
  loaded: () => Promise<boolean>;
  what: string;
}): Promise<void> {
  await vi.waitFor(
    async () => {
      if (!(await loaded())) throw new Error(`ClickHouse has not loaded ${what} yet`);
    },
    { timeout: RELOAD_TIMEOUT_MS, interval: 250 },
  );
}

/** The shared run's plan, re-aimed by `privatePlanOf`; the shared server is never converged. */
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
    settings: { LWQL_ACCESS_MODEL_MODE: "rendered" },
    openRepository: () => {
      throw new Error("the shared server is not converged by this suite");
    },
  };
}

/** Runs every step even when an earlier one fails, so no container is left running. */
async function runEvery({
  steps,
  failure,
}: {
  steps: (() => Promise<unknown> | undefined)[];
  failure: string;
}): Promise<void> {
  const failures: unknown[] = [];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(failures, failure);
  }
}

type TenantCount = { TenantId: string; rows: number };

describe("given one organisation's private reader on a ClickHouse holding two organisations' tenants", () => {
  let clickHouse: LangWatchQLClickHouseHarness;
  let scope: ScopeHarness;
  let database: string;
  let definition: LwqlAccessModelDefinition;
  /** The users.d file the render task wrote, and where the server reads it. */
  let usersFile: { target: string; contents: string };
  /** Each project's key hash, from its own lwqlKey as the app computes it. */
  let capabilityA: string;
  let capabilityB: string;
  const opened: ClickHouseClient[] = [];

  /** Signs in as the private reader, never the admin, and proves who it is before any claim. */
  async function privateReader(capability?: string): Promise<ClickHouseClient> {
    const client = createClient({
      url: clickHouse.httpUrl,
      username: definition.user.name,
      password: READER_PASSWORD,
      log: { level: ClickHouseLogLevel.OFF },
    });
    opened.push(client);
    if (capability !== undefined) {
      carryCapability({ client, setting: TENANT_SETTING, capability, projectIds: [PROJECT_A] });
    }
    const [identity] = await selectRows<{ user: string }>(client, "SELECT currentUser() AS user");
    expect(identity?.user, "the claim below must run as the private reader").toBe(
      definition.user.name,
    );
    return client;
  }

  /** Rows per tenant in the source table, as `client` sees them. */
  async function tenantCounts(client: ClickHouseClient): Promise<TenantCount[]> {
    const rows = await selectRows<{ TenantId: string; n: string | number }>(
      client,
      `SELECT TenantId, count() AS n FROM ${database}.${SOURCE_TABLE} GROUP BY TenantId ORDER BY TenantId`,
    );
    return rows.map((row) => ({ TenantId: row.TenantId, rows: Number(row.n) }));
  }

  function viewTenants(client: ClickHouseClient): Promise<{ TenantId: string }[]> {
    return selectRows<{ TenantId: string }>(
      client,
      `SELECT DISTINCT TenantId FROM ${database}.${VIEW} ORDER BY TenantId`,
    );
  }

  /** Both tenants hold rows, so every zero-rows claim below has rows it could have leaked. */
  function seedControl() {
    return recordSeedControl({
      harness: clickHouse,
      table: SOURCE_TABLE,
      tenantColumn: "TenantId",
      database,
    });
  }

  async function storagesOf(table: "users" | "settings_profiles", name: string): Promise<string[]> {
    const rows = await selectRows<{ storage: string }>(
      clickHouse.admin,
      `SELECT storage FROM system.${table} WHERE name = '${name}' ORDER BY storage`,
    );
    return rows.map((row) => row.storage);
  }

  /** Each `database.table` a row policy applying to the reader polices, from any store. */
  async function policedObjects(): Promise<string[]> {
    const rows = await selectRows<{ object: string }>(
      clickHouse.admin,
      `SELECT DISTINCT concat(database, '.', table) AS object FROM system.row_policies ` +
        `WHERE has(apply_to_list, '${definition.user.name}') ORDER BY object`,
    );
    return rows.map((row) => row.object);
  }

  async function capabilityOf(projectId: string): Promise<string> {
    const lwqlKey = await scope.admin(
      `SELECT "lwqlKey" FROM ${q(SCHEMA)}."Project" WHERE "id" = '${projectId}'`,
    );
    if (lwqlKey === "") throw new Error(`the seeded project ${projectId} has no lwqlKey`);
    return lwqlCapability.tenantCapability({ secret: lwqlKey });
  }

  /** The private upgrade's converge, rendered mode: views and engine tables, no access entity. */
  async function convergePrivateServer(): Promise<void> {
    const url = new URL(clickHouse.connectionUrl);
    url.pathname = `/${database}`;
    const read = readPrivateRoute({ url: url.toString() });
    if ("refusal" in read) throw new Error(`the private route is refused: ${read.refusal}`);
    const plan = privatePlanOf({
      shared: sharedPlan(),
      endpoint: { organizationId: ORG_A, url: url.toString() },
      address: read.route,
      reader: {
        username: definition.user.name,
        settingsProfile: definition.profile.name,
        password: READER_PASSWORD,
      },
      keyMapMode: "postgres",
    });
    const repository = plan.openRepository();
    try {
      await convergeLwqlPrivateRepository({ repository, plan });
    } finally {
      await repository.close();
    }
  }

  beforeAll(async () => {
    const [clickHouseStart, scopeStart] = await Promise.allSettled([
      startLangWatchQLClickHouse({
        suite: "private_reader",
        facts: "migrated",
        extraConfigFiles: [OWN_SERVER_CONFIG],
      }),
      startScopeHarness(),
    ]);
    // Each started harness is kept, so afterAll stops it even when the other failed to start.
    if (clickHouseStart.status === "fulfilled") {
      clickHouse = clickHouseStart.value;
    }
    if (scopeStart.status === "fulfilled") {
      scope = scopeStart.value;
    }
    const failedStart = [clickHouseStart, scopeStart].find(
      (started): started is PromiseRejectedResult => started.status === "rejected",
    );
    if (failedStart) {
      throw failedStart.reason;
    }
    // The private server's one database holds the migrated facts and, once converged, the views.
    database = clickHouse.factDatabase;
    await scope.applyAll(provisioning.postgresProjectKeysStatements({ schema: SCHEMA }));
    const renderSource = {
      LWQL_RENDER_PRIVATE_ORGANIZATION_ID: ORG_A,
      LWQL_RENDER_PRIVATE_DATABASE: database,
      [LWQL_RENDER_PRIVATE_READER_PASSWORD_SHA256]: sha256Hex(READER_PASSWORD),
    };
    definition = lwqlPrivateAccessModelDefinitionFromSource({
      organizationId: ORG_A,
      source: renderSource,
    });
    usersFile = await renderedUsersFile(renderSource);
    // A reused server keeps the last run's file, or an earlier run's SQL-created reader.
    await unmountConfigFile({ harness: clickHouse, target: usersFile.target });
    await clickHouse.applyAsAdmin([
      `DROP USER IF EXISTS ${definition.user.name}`,
      `DROP SETTINGS PROFILE IF EXISTS ${definition.profile.name}`,
      ...definition.rowPolicies.map(
        (policy) =>
          `DROP ROW POLICY IF EXISTS ${policy.name} ON ${policy.database}.${policy.table}`,
      ),
    ]);
    // As infra mounts it: a config.d file holding the organisation's own PostgreSQL login.
    await writeNamedCollectionFile({
      harness: clickHouse,
      collection: LWQL_RENDERED_NAMED_COLLECTION,
      values: {
        host: scope.postgres.container.getIpAddress("bridge"),
        port: 5432,
        database: scope.postgres.container.getDatabase(),
        user: READER_A,
        password: LOGIN_PASSWORD,
      },
    });
    // Production order: users.d is mounted at boot, then the upgrade converges the views.
    await mountConfigFile({ harness: clickHouse, ...usersFile });
    await waitForReload({
      loaded: async () => (await storagesOf("users", definition.user.name)).includes("users_xml"),
      what: `the reader ${definition.user.name} from ${usersFile.target}`,
    });
    await convergePrivateServer();
    [capabilityA, capabilityB] = await Promise.all([
      capabilityOf(PROJECT_A),
      capabilityOf(PROJECT_B),
    ]);
  }, 600_000);

  afterAll(async () => {
    const converged = clickHouse && usersFile;
    await runEvery({
      failure: "Cleaning up the private reader suite failed",
      steps: [
        () => Promise.all(opened.map((client) => client.close())),
        ...(converged
          ? [
              () => unmountConfigFile({ harness: clickHouse, target: usersFile.target }),
              // A reused server reloads engine tables at restart; one without its collection
              // never loads.
              () => clickHouse.applyAsAdmin([`DROP DATABASE IF EXISTS ${database}`]),
              () =>
                removeNamedCollectionFile({
                  harness: clickHouse,
                  collection: LWQL_RENDERED_NAMED_COLLECTION,
                }),
            ]
          : []),
        () => clickHouse?.stop(),
        () => scope?.stop(),
      ],
    });
  });

  describe("when the reader carries its own project's key hash", () => {
    /** @scenario "The private reader sees only its own organisation's tenants" */
    it("reads every row of its own tenant and none of the other tenant's, at the table and the view", async () => {
      const control = await seedControl();
      const reader = await privateReader(capabilityA);

      expect(await tenantCounts(reader)).toEqual([{ TenantId: PROJECT_A, rows: control.tenantA }]);
      expect(await viewTenants(reader)).toEqual([{ TenantId: PROJECT_A }]);
    });

    /** @scenario "The private reader sees only its own organisation's tenants" */
    it("holds on the server exactly the grants and row policies the definition names", async () => {
      const granted = await selectRows<{ object: string }>(
        clickHouse.admin,
        `SELECT DISTINCT concat(database, '.', table) AS object FROM system.grants ` +
          `WHERE user_name = '${definition.user.name}' ORDER BY object`,
      );
      const policed = await policedObjects();
      const objects = (targets: readonly { database: string; table: string }[]) =>
        [...new Set(targets.map((target) => `${target.database}.${target.table}`))].toSorted();

      expect(granted.map((row) => row.object)).toEqual(objects(definition.grants));
      expect(policed).toEqual(objects(definition.rowPolicies));
      expect(policed).toContain(`${database}.${LWQL_PROJECT_KEYS_VIEW}`);
    });
  });

  describe("when the server loads the reader from the rendered users.d file", () => {
    /** @scenario "The private reader is loaded from the users.d file the render task writes" */
    it("holds the reader, its profile and every policy in the users_xml store, none by statement", async () => {
      const mounted = await requireContainer(clickHouse).exec(["cat", usersFile.target]);
      const policyStorages = await selectRows<{ storage: string }>(
        clickHouse.admin,
        `SELECT DISTINCT storage FROM system.row_policies ` +
          `WHERE has(apply_to_list, '${definition.user.name}')`,
      );

      expect(mounted.exitCode).toBe(0);
      expect(mounted.stdout, "the server must read the render task's own bytes").toBe(
        usersFile.contents,
      );
      expect(await storagesOf("users", definition.user.name)).toEqual(["users_xml"]);
      expect(await storagesOf("settings_profiles", definition.profile.name)).toEqual(["users_xml"]);
      expect(policyStorages.map((row) => row.storage)).toEqual(["users_xml"]);
    });
  });

  describe("when the reader carries no key setting", () => {
    /** @scenario "The private reader with no key setting reads nothing" */
    it("reads zero rows with no tenant setting and with an empty one", async () => {
      await seedControl();

      for (const reader of [await privateReader(), await privateReader("")]) {
        expect(await tenantCounts(reader)).toEqual([]);
        expect(await viewTenants(reader)).toEqual([]);
      }
    });
  });

  describe("when the reader carries a hash its key map does not hold", () => {
    /** @scenario "The private reader with a wrong key hash reads nothing" */
    it("reads zero rows for a hash no project holds and for the shared server's hash of its own tenant", async () => {
      await seedControl();

      for (const capability of [UNMAPPED_KEY_HASH, TENANT_A.keyHash]) {
        const reader = await privateReader(capability);
        expect(await tenantCounts(reader)).toEqual([]);
        expect(await viewTenants(reader)).toEqual([]);
      }
    });
  });

  describe("when the reader carries another organisation's project key hash", () => {
    /** @scenario "The private reader with another organisation's key hash reads nothing" */
    it("reads zero rows, though that organisation's login resolves the hash to its tenant", async () => {
      const control = await seedControl();
      const resolvedBy = (user: string) =>
        scope.runAs({
          user,
          sql:
            `SELECT coalesce(string_agg("TenantId", ','), '') ` +
            `FROM ${q(LWQL_SCOPED_SCHEMA)}.${q(LWQL_PROJECT_KEYS_VIEW)} WHERE "KeyHash" = '${capabilityB}'`,
        });
      expect(
        await resolvedBy(READER_B),
        "the hash must be a live key of the other organisation",
      ).toBe(PROJECT_B);
      expect(await resolvedBy(READER_A)).toBe("");
      expect(control.tenantB).toBeGreaterThan(0);

      const reader = await privateReader(capabilityB);
      expect(await tenantCounts(reader)).toEqual([]);
      expect(await viewTenants(reader)).toEqual([]);
    });
  });

  describe("when the reader reaches outside its grants", () => {
    /** @scenario "The private reader cannot read a table, view or column outside its grants" */
    it("is refused an ungranted table, a view created after its grants and an ungranted column", async () => {
      const reader = await privateReader(capabilityA);
      const grantedColumns = new Set(
        definition.grants
          .filter((grant) => grant.database === database && grant.table === SOURCE_TABLE)
          .flatMap((grant) => grant.columns ?? []),
      );
      const columns = await selectRows<{ name: string }>(
        clickHouse.admin,
        `SELECT name FROM system.columns WHERE database = '${database}' AND table = '${SOURCE_TABLE}' ORDER BY position`,
      );
      const ungrantedColumn = columns.find((column) => !grantedColumns.has(column.name))?.name;
      if (ungrantedColumn === undefined) {
        throw new Error(
          `every ${SOURCE_TABLE} column is granted, so no column refusal can be shown`,
        );
      }

      await clickHouse.applyAsAdmin([
        `CREATE OR REPLACE VIEW ${database}.${UNGRANTED_VIEW} AS SELECT TenantId FROM ${database}.${SOURCE_TABLE}`,
      ]);
      try {
        const refused: [string, string][] = [
          [
            "an ungranted table, the shared reader's key map",
            `SELECT count() FROM ${database}.${clickHouse.names.keyMapTable}`,
          ],
          ["a view created after the grants", `SELECT count() FROM ${database}.${UNGRANTED_VIEW}`],
          ["an ungranted column", `SELECT \`${ungrantedColumn}\` FROM ${database}.${SOURCE_TABLE}`],
        ];
        for (const [label, query] of refused) {
          await expectClickHouseError(
            () => selectRows(reader, query),
            CLICKHOUSE_ERROR_CODE.ACCESS_DENIED,
            label,
          );
        }
      } finally {
        await clickHouse.applyAsAdmin([`DROP VIEW IF EXISTS ${database}.${UNGRANTED_VIEW}`]);
      }
    });
  });

  describe("when the reader's grants are listed", () => {
    /** @scenario "The private reader holds SELECT grants only" */
    it("holds only SELECT on its own database, no forbidden privilege and no role", async () => {
      const lines = await selectRows<Record<string, string>>(
        clickHouse.admin,
        `SHOW GRANTS FOR ${definition.user.name}`,
      ).then((rows) => rows.flatMap((row) => Object.values(row)));
      const roles = await selectRows<{ granted_role_name: string }>(
        clickHouse.admin,
        `SELECT granted_role_name FROM system.role_grants WHERE user_name = '${definition.user.name}'`,
      );

      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) {
        expect(line).toMatch(
          new RegExp(
            `^GRANT SELECT(\\([^)]*\\))? ON ${database}\\.\\S+ TO ${definition.user.name}$`,
          ),
        );
        // The privilege alone: a column or table name is not a privilege.
        const privilege = line.replace(/\([^)]*\)/, "").split(" ON ")[0] ?? "";
        for (const forbidden of FORBIDDEN_GRANTS) expect(privilege).not.toContain(forbidden);
      }
      expect(roles).toEqual([]);
    });

    /** @scenario "The private reader holds SELECT grants only" */
    it("is refused postgresql() over lwql_postgres, so the collection's login stays the key map's", async () => {
      const reader = await privateReader(capabilityA);

      await expectClickHouseError(
        () =>
          selectRows(
            reader,
            `SELECT * FROM postgresql(${LWQL_RENDERED_NAMED_COLLECTION}, ` +
              `schema = '${LWQL_SCOPED_SCHEMA}', table = '${LWQL_PROJECT_KEYS_VIEW}')`,
          ),
        CLICKHOUSE_ERROR_CODE.ACCESS_DENIED,
        "postgresql() over lwql_postgres",
      );
    });
  });

  describe("when a row policy of the reader is detached", () => {
    /** @scenario "Detaching a private reader's row policy makes the other tenant's rows visible" */
    it("exposes the other tenant's rows, and hides them again once the rendered file is back", async () => {
      const policy = definition.rowPolicies.find(
        (candidate) => candidate.database === database && candidate.table === SOURCE_TABLE,
      );
      // Before the try: the finally restores the file, so a missing policy fails first.
      if (!policy) throw new Error(`the definition polices no ${database}.${SOURCE_TABLE}`);
      const policed = `${policy.database}.${policy.table}`;
      await seedControl();
      const reader = await privateReader(capabilityA);

      // A file-defined policy cannot be dropped by statement: the file is rewritten without it.
      let exposed: TenantCount[] = [];
      try {
        await mountConfigFile({
          harness: clickHouse,
          target: usersFile.target,
          contents: accessModelDefinition.renderUsersD({
            ...definition,
            rowPolicies: definition.rowPolicies.filter((candidate) => candidate !== policy),
          }),
        });
        await waitForReload({
          loaded: async () => !(await policedObjects()).includes(policed),
          what: `the users.d file without the ${policed} policy`,
        });
        exposed = await tenantCounts(reader);
      } finally {
        await mountConfigFile({ harness: clickHouse, ...usersFile });
        await waitForReload({
          loaded: async () => (await policedObjects()).includes(policed),
          what: "the rendered users.d file again",
        });
      }

      expect(
        exposed.map((row) => row.TenantId),
        "removing the row policy changed nothing: the policy is not what bounds the read",
      ).toEqual([PROJECT_A, PROJECT_B]);
      expect(
        (await tenantCounts(reader)).map((row) => row.TenantId),
        "the row policy was not restored",
      ).toEqual([PROJECT_A]);
    });
  });
});
