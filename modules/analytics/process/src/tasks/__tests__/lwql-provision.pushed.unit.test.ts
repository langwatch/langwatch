/**
 * A pushed organisation's private converge, as the statements it sends: a local key map on the
 * database's own engine, swapped only where the server holds another, and nothing over PostgreSQL.
 * @see specs/lwql/isolation.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import type { LangWatchQLProvisioningRepository } from "../../repositories/langwatch-ql-provisioning.repository.ts";
import {
  LWQL_MANAGED_HIDDEN_SYSTEM_TABLES,
  LWQL_RENAMED_SYSTEM_TABLES_SQL,
} from "../../rules/lwql-managed-server.rules.ts";
import type { LwqlKeyMapMode } from "../../rules/lwql-private-key-map-mode.rules.ts";
import { LWQL_VIEW_CATALOG } from "../../rules/lwql-view-catalog.rules.ts";
import { LangWatchQLCatalogShapesService } from "../../services/langwatch-ql-catalog-shapes.service.ts";
import { convergeLwqlPrivateRepository, type LwqlConvergencePlan } from "../lwql-provision.task.ts";

const KEY_MAP = "acme_db.lwql_project_keys";
const COLUMNS = "(KeyHash String, TenantId String)";
const POSTGRES_RESIDENT_VIEWS = LangWatchQLCatalogShapesService.create()
  .postgresViews(LWQL_VIEW_CATALOG)
  .map((view) => view.name);

const PLAN: LwqlConvergencePlan = {
  request: {
    requested: true,
    complete: true,
    connection: {
      url: "https://acme.invalid:8443",
      username: "langwatch_lwql_0123456789ab",
      password: "fake-reader-password",
      database: "acme_db",
      tenantSetting: "custom_lwql_key_hash",
    },
    postgresReaderPassword: "",
    endpoint: { host: "", port: 0, database: "" },
  },
  names: {
    database: "acme_db",
    restrictedUser: "langwatch_lwql_0123456789ab",
    settingsProfile: "langwatch_lwql_0123456789ab_profile",
    keyMapTable: "lwql_project_keys",
    tenantSetting: "custom_lwql_key_hash",
  },
  sourceDatabase: () => "acme_db",
  schema: "lwql_scoped",
  settings: {},
  openRepository: () => {
    throw new Error("the converge is handed its repository");
  },
};

/**
 * A pushed server as its system tables answer. Its collection is never asked about: the fixture
 * throws by name on `readCollectionState` and `probePostgresCollection`.
 */
function pushedServer({
  hosts = 1,
  databaseEngine,
  keyMapEngine,
}: {
  hosts?: number;
  databaseEngine: string;
  keyMapEngine?: string;
}) {
  const statements: string[] = [];
  const getThreadCap = vi.fn(async () => 2);
  const addFinalPruning = vi.fn(async () => undefined);
  const repository = createApiFixture<LangWatchQLProvisioningRepository>(
    {
      inventoryConfigStore: async () => [],
      getThreadCap,
      holdsFinalPruning: async () => false,
      opensEveryPartition: async () => true,
      addFinalPruning,
      queryRows: async (sql) => {
        // The managed guard looking for the user or function it has just created.
        if (sql.includes("hostName()")) return [{ hosts: String(hosts) }];
        if (sql.includes("system.clusters")) return [{ host_count: String(hosts) }];
        if (sql.includes("system.replicas")) return [{ max_total_replicas: String(hosts) }];
        if (sql.includes("system.databases")) return [{ engine: databaseEngine }];
        if (sql === LWQL_RENAMED_SYSTEM_TABLES_SQL) {
          return [{ name: "query_log_0" }, { name: "query_log_12" }, { name: "metric_log_0" }];
        }
        if (sql.includes("system.tables")) {
          return keyMapEngine === undefined ? [] : [{ engine: keyMapEngine }];
        }
        if (sql.includes("system.users")) return [{ storage: "users_xml" }];
        return [];
      },
      runStatements: async (input) => {
        statements.push(...input.statements);
        return { skipped: [] };
      },
      close: async () => undefined,
    },
    "PushedServer",
  );
  return { repository, statements, getThreadCap, addFinalPruning };
}

async function convergedStatements({
  keyMapMode = "pushed",
  accessModel = "rendered",
  ...server
}: {
  keyMapMode?: LwqlKeyMapMode;
  accessModel?: "rendered" | "sql";
  hosts?: number;
  databaseEngine: string;
  keyMapEngine?: string;
}): Promise<string[]> {
  const { repository, statements } = pushedServer(server);
  await convergeLwqlPrivateRepository({
    repository,
    plan: { ...PLAN, keyMapMode, settings: { LWQL_ACCESS_MODEL_MODE: accessModel } },
  });
  return statements;
}

/** Each statement creating the key map, whichever CREATE form it takes. */
const isKeyMapCreate = (statement: string) =>
  statement.startsWith("CREATE ") && statement.includes(`${KEY_MAP} ${COLUMNS}`);
const keyMapStatements = (statements: readonly string[]) => statements.filter(isKeyMapCreate);

describe("given a pushed organisation's single-host server on an Atomic database", () => {
  /** @scenario "The upgrade provisions a pushed server on a non-Replicated database that cannot reach LangWatch's PostgreSQL" */
  it("creates a local MergeTree key map and asks nothing of lwql_postgres", async () => {
    const statements = await convergedStatements({ databaseEngine: "Atomic" });

    expect(keyMapStatements(statements)).toEqual([
      `CREATE TABLE IF NOT EXISTS ${KEY_MAP} ${COLUMNS} ENGINE = MergeTree ORDER BY KeyHash`,
    ]);
  });

  /** @scenario "The upgrade provisions a pushed server on a non-Replicated database that cannot reach LangWatch's PostgreSQL" */
  it("sends no PostgreSQL-engine table, no named collection and no view over PostgreSQL", async () => {
    const statements = await convergedStatements({ databaseEngine: "Atomic" });
    const all = statements.join("\n");

    expect(all).not.toMatch(/PostgreSQL\(/);
    expect(all).not.toMatch(/NAMED COLLECTION/);
    expect(all).not.toContain("lwql_postgres");
    for (const view of POSTGRES_RESIDENT_VIEWS) {
      expect(all).not.toMatch(new RegExp(`VIEW acme_db\\.${view}\\b`));
    }
    expect(all).toMatch(/CREATE OR REPLACE VIEW acme_db\.traces/);
  });

  /** @scenario "The upgrade provisions a pushed server on a non-Replicated database that cannot reach LangWatch's PostgreSQL" */
  it("creates the key map before any view the row policies read it under", async () => {
    const statements = await convergedStatements({ databaseEngine: "Atomic" });

    const keyMap = statements.findIndex(isKeyMapCreate);
    const firstView = statements.findIndex((statement) => statement.includes(" VIEW "));
    expect(keyMap).toBeGreaterThanOrEqual(0);
    expect(keyMap).toBeLessThan(firstView);
  });

  /** @scenario "The upgrade provisions a pushed server on a non-Replicated database that cannot reach LangWatch's PostgreSQL" */
  it("keeps a MergeTree key map it already holds, so its pushed rows stay", async () => {
    const statements = await convergedStatements({
      databaseEngine: "Atomic",
      keyMapEngine: "MergeTree",
    });

    expect(keyMapStatements(statements)).toEqual([
      `CREATE TABLE IF NOT EXISTS ${KEY_MAP} ${COLUMNS} ENGINE = MergeTree ORDER BY KeyHash`,
    ]);
  });
});

describe("given a pushed organisation's server whose key map is still PostgreSQL-engine", () => {
  /** @scenario "A server switched from postgres to pushed gets a local key map with its policies intact" */
  it("replaces it in one statement with a local MergeTree", async () => {
    const statements = await convergedStatements({
      databaseEngine: "Atomic",
      keyMapEngine: "PostgreSQL",
    });

    expect(keyMapStatements(statements)).toEqual([
      `CREATE OR REPLACE TABLE ${KEY_MAP} ${COLUMNS} ENGINE = MergeTree ORDER BY KeyHash`,
    ]);
    expect(statements.some((statement) => statement.startsWith("DROP"))).toBe(false);
  });

  /** @scenario "A server switched from postgres to pushed gets a local key map with its policies intact" */
  it("in sql mode re-states the reader's self-policy on the key map after replacing it", async () => {
    const statements = await convergedStatements({
      accessModel: "sql",
      databaseEngine: "Atomic",
      keyMapEngine: "PostgreSQL",
    });

    const replaced = statements.findIndex((statement) =>
      statement.startsWith(`CREATE OR REPLACE TABLE ${KEY_MAP} `),
    );
    const selfPolicy = statements.findIndex((statement) =>
      statement.startsWith(`CREATE ROW POLICY OR REPLACE lwql_project_keys_self ON ${KEY_MAP}`),
    );
    expect(replaced).toBeGreaterThanOrEqual(0);
    expect(selfPolicy).toBeGreaterThan(replaced);
    expect(statements.join("\n")).not.toMatch(/NAMED COLLECTION|PostgreSQL\(/);
  });
});

describe("given a pushed organisation's two-replica server on a Replicated database", () => {
  /** @scenario "A pushed key map on a Replicated database is replicated" */
  it("creates the key map as a ReplicatedMergeTree with no Keeper path of its own", async () => {
    const statements = await convergedStatements({ hosts: 2, databaseEngine: "Replicated" });

    expect(keyMapStatements(statements)).toEqual([
      `CREATE TABLE IF NOT EXISTS ${KEY_MAP} ${COLUMNS} ` +
        "ENGINE = ReplicatedMergeTree ORDER BY KeyHash",
    ]);
  });

  /** @scenario "A plain MergeTree key map left on a Replicated database is replaced" */
  it("replaces a plain MergeTree key map an earlier build left there", async () => {
    const statements = await convergedStatements({
      hosts: 2,
      databaseEngine: "Replicated",
      keyMapEngine: "MergeTree",
    });

    expect(keyMapStatements(statements)).toEqual([
      `CREATE OR REPLACE TABLE ${KEY_MAP} ${COLUMNS} ` +
        "ENGINE = ReplicatedMergeTree ORDER BY KeyHash",
    ]);
  });

  /** @scenario "A pushed key map on a Replicated database is replicated" */
  it("keeps a ReplicatedMergeTree key map it already holds", async () => {
    const statements = await convergedStatements({
      hosts: 2,
      databaseEngine: "Replicated",
      keyMapEngine: "ReplicatedMergeTree",
    });

    expect(keyMapStatements(statements)).toEqual([
      `CREATE TABLE IF NOT EXISTS ${KEY_MAP} ${COLUMNS} ` +
        "ENGINE = ReplicatedMergeTree ORDER BY KeyHash",
    ]);
  });
});

describe("given a pushed organisation's server that is managed, and the same one self-run", () => {
  const converged = async (
    serverKind: "managed" | "self-run",
    accessModel: "rendered" | "sql" = "sql",
  ) => {
    const { repository, statements, getThreadCap, addFinalPruning } = pushedServer({
      databaseEngine: "Replicated",
    });
    await convergeLwqlPrivateRepository({
      repository,
      plan: {
        ...PLAN,
        keyMapMode: "pushed",
        serverKind,
        settings: { LWQL_ACCESS_MODEL_MODE: accessModel },
      },
    });
    return { statements, getThreadCap, addFinalPruning };
  };
  const profileOf = (statements: readonly string[]) =>
    statements.find((statement) => statement.startsWith("CREATE SETTINGS PROFILE"));

  /** @scenario "The reader's profile keeps FINAL reads inside their time bound" */
  it("adds the FINAL setting to the self-run reader's profile alone, and only in sql mode", async () => {
    const selfRun = await converged("self-run");
    const managed = await converged("managed");
    const rendered = await converged("self-run", "rendered");

    expect(selfRun.addFinalPruning.mock.calls).toEqual([[{ profile: PLAN.names.settingsProfile }]]);
    expect(managed.addFinalPruning).not.toHaveBeenCalled();
    expect(managed.statements.join("\n")).not.toContain("ADD SETTINGS");
    expect(rendered.addFinalPruning).not.toHaveBeenCalled();
  });

  /** @scenario "The reader's profile stays within a managed server's thread cap" */
  it("caps the managed reader's threads alone and reads no cap on the self-run server", async () => {
    const managed = await converged("managed");
    const selfRun = await converged("self-run");

    expect(profileOf(managed.statements)).toContain("max_threads = 2 CONST");
    expect(profileOf(selfRun.statements)).toContain("max_threads = 4 CONST");
    expect(selfRun.getThreadCap).not.toHaveBeenCalled();
  });

  /** @scenario "A row policy on a managed server carries the name of its reader" */
  it("names the managed reader's policies after it and the self-run ones after their table", async () => {
    const policiesOf = async (serverKind: "managed" | "self-run") =>
      (await converged(serverKind)).statements.flatMap(
        (statement) =>
          /^CREATE ROW POLICY OR REPLACE (\w+) ON acme_db\./.exec(statement)?.slice(1) ?? [],
      );
    const selfRun = await policiesOf("self-run");

    expect(selfRun).toContain("trace_summaries_tenant");
    expect(selfRun).toContain("lwql_project_keys_self");
    expect(await policiesOf("managed")).toEqual(
      selfRun.map((name) => `${PLAN.names.restrictedUser}_${name}`),
    );
  });

  /** @scenario "A row policy on a managed server carries the name of its reader" */
  it("keeps the name of a policy that has the reader in it on every server", async () => {
    const reader = PLAN.names.restrictedUser;
    const policy = `CREATE ROW POLICY OR REPLACE user_query_log_hidden_${reader} ON system.`;

    expect((await converged("managed")).statements.join("\n")).toContain(policy);
    expect((await converged("self-run")).statements.join("\n")).toContain(policy);
  });

  /** @scenario "The reader on a managed server is given no row of other users' statements" */
  it("hides each statement log from the managed reader before its grants", async () => {
    const managed = (await converged("managed")).statements;
    const selfRun = (await converged("self-run")).statements;

    const reader = PLAN.names.restrictedUser;
    const grants = managed.findIndex((statement) => statement.startsWith("GRANT "));
    const hidden = [...LWQL_MANAGED_HIDDEN_SYSTEM_TABLES, "query_log_0", "query_log_12"];
    for (const table of hidden) {
      const at = managed.indexOf(
        `CREATE ROW POLICY OR REPLACE ${reader}_hidden_${table} ON system.${table}\n` +
          `  USING 0 AS RESTRICTIVE\n  TO ${reader}`,
      );
      expect(at, table).toBeGreaterThanOrEqual(0);
      expect(at, table).toBeLessThan(grants);
    }
    expect(managed.join("\n")).not.toContain("metric_log_0");
    expect(selfRun.join("\n")).not.toContain("RESTRICTIVE");
    expect(selfRun.filter((statement) => statement.includes(" ON system."))).toEqual([
      expect.stringContaining(" ON system.user_query_log\n"),
    ]);
  });
});

describe("given a postgres-mode organisation's server", () => {
  /** @scenario "The key map mode is read from the organisation's own variable, case-sensitively" */
  it("still proves lwql_postgres and makes the key map a PostgreSQL-engine table", async () => {
    const statements: string[] = [];
    const repository = createApiFixture<LangWatchQLProvisioningRepository>(
      {
        readCollectionState: async () => ({ available: ["lwql_postgres"], bound: {} }),
        inventoryConfigStore: async () => [],
        queryRows: async (sql) => (sql.includes("system.users") ? [{ storage: "users_xml" }] : []),
        runStatements: async (input) => {
          statements.push(...input.statements);
          return { skipped: [] };
        },
        close: async () => undefined,
      },
      "PostgresModeServer",
    );

    await convergeLwqlPrivateRepository({
      repository,
      plan: { ...PLAN, keyMapMode: "postgres" },
    });

    const [keyMap, ...others] = keyMapStatements(statements);
    expect(others).toEqual([]);
    expect(keyMap).toContain(
      `CREATE OR REPLACE TABLE ${KEY_MAP} ${COLUMNS} ` +
        "ENGINE = PostgreSQL(lwql_postgres, table='lwql_project_keys', schema='lwql_scoped')",
    );
    expect(statements.join("\n")).not.toMatch(/MergeTree/);
  });
});
