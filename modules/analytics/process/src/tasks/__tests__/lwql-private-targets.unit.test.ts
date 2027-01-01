/**
 * Provisioning LangWatchQL on each organisation's own ClickHouse: the real plan and statement
 * builders over a recorded converge and a stubbed repository.
 * @see specs/lwql/api.feature
 */
import { createHash } from "node:crypto";

import type * as Observability from "@langwatch/observability";
import { privateRouteNameOf } from "@langwatch/process-stores";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { LwqlManagedPostgresLoginError } from "../../features/provisioning/services/langwatch-ql-managed-postgres-login.service.ts";
import {
  LangWatchQLSelfProvisioningService,
  LwqlPrivateCollectionAbsentError,
} from "../../features/provisioning/services/langwatch-ql-self-provisioning.service.ts";
import type { LangWatchQLProvisioningRepository } from "../../repositories/langwatch-ql-provisioning.repository.ts";
import { parsePrivateKeyMapModes } from "../../rules/lwql-private-key-map-mode.rules.ts";
import { parsePrivatePostgresLogins } from "../../rules/lwql-private-postgres-url.rules.ts";
import {
  parsePrivateReaderPasswords,
  privateReaderOf,
} from "../../rules/lwql-private-reader.rules.ts";
import { LwqlManagedServerOtherReaderError } from "../../services/langwatch-ql-managed-reader.service.ts";
import {
  LwqlPrivateDatabaseNotReplicatedError,
  LwqlPrivateReplicasUnreachableError,
  LwqlPrivateStaleSqlReaderError,
  provisionLwqlPrivateTargets,
} from "../lwql-private-targets.task.ts";
import { convergeLwqlPrivateRepository, type LwqlConvergencePlan } from "../lwql-provision.task.ts";

/** The rules' parse with the private families' own name split, as every caller passes. */
const readerPasswordsOf = (source: Record<string, string | undefined>) =>
  parsePrivateReaderPasswords({ source, nameOf: privateRouteNameOf });

const { logCalls, policyRows, policyChecks, readerByUrl, readerStorage } = vi.hoisted(() => ({
  logCalls: [] as { level: string; fields: unknown; message: unknown }[],
  /** 1: each table has the reader's own policy; 0: the first has none; 2: only another reader's. */
  policyRows: { n: 1 },
  policyChecks: [] as { url: string; tables: readonly string[] }[],
  readerByUrl: new Map<string, string>(),
  /** Where the post-converge check finds the reader; null: the server does not hold it. */
  readerStorage: { value: "users_xml" as string | null },
}));
vi.mock("@langwatch/observability", async (importActual) => {
  const actual = await importActual<typeof Observability>();
  const at =
    (level: string) =>
    (...args: unknown[]) => {
      logCalls.push({ level, fields: args.length > 1 ? args[0] : undefined, message: args.at(-1) });
    };
  return {
    ...actual,
    createLogger: () => ({
      info: at("info"),
      warn: at("warn"),
      error: at("error"),
      debug: at("debug"),
    }),
  };
});
vi.mock("../../repositories/clickhouse/clickhouse.langwatch-ql-provisioning.repository.ts", () => ({
  ClickHouseLangWatchQLProvisioningRepository: {
    open: ({ url }: { url: string }) => ({
      queryRows: async (sql: string) =>
        sql.includes("system.users") && readerStorage.value !== null
          ? [{ storage: readerStorage.value }]
          : [],
      findRowPolicies: async ({ tables }: { tables: readonly string[] }) => {
        policyChecks.push({ url, tables });
        const reader = policyRows.n === 2 ? "langwatch_lwql_other" : (readerByUrl.get(url) ?? "");
        return (policyRows.n === 0 ? tables.slice(1) : tables).map((table) => ({
          table,
          appliesTo: [reader],
          appliesToAll: false,
          hasExceptions: false,
        }));
      },
      close: async () => undefined,
    }),
  },
}));

const PEPPER = "test-pepper";
const ADMIN_URL = "https://route-admin:route-admin-pw@acme.invalid:8443/acme_db";
const OTHER_URL = "https://other-admin:other-admin-pw@other.invalid:8443/other_db";
const SHARED_URL = "http://default:shared-pw@shared.invalid:8123/langwatch";
const POSTGRES = { endpoint: { host: "postgres", port: 5432, database: "langwatch" } };

const SHARED_PLAN: LwqlConvergencePlan = {
  request: {
    requested: true,
    complete: true,
    connection: {
      url: "http://shared.invalid:8123",
      username: "langwatch_lwql",
      password: "shared-lwql-password",
      database: "langwatch",
      tenantSetting: "custom_lwql_key_hash",
    },
    postgresReaderPassword: "pg-reader-password",
    ...POSTGRES,
  },
  names: {
    database: "langwatch",
    restrictedUser: "langwatch_lwql",
    settingsProfile: "langwatch_profile",
    keyMapTable: "lwql_api_key_tenant_map",
    tenantSetting: "custom_lwql_key_hash",
  },
  sourceDatabase: () => "langwatch",
  schema: "public",
  settings: {},
  openRepository: () => {
    throw new Error("the shared repository is never opened by a private target");
  },
};

/** The fake own reader password a run gives each organisation unless told otherwise. */
const ownPasswordOf = (organizationId: string) =>
  `fake-own-reader-password-0123456789-${organizationId}`;

function run({
  endpoints,
  keyPepper = PEPPER,
  readerPasswords,
  keyMapVariables = {},
  postgresVariables = {},
  converge = async () => undefined,
  shared = SHARED_PLAN,
}: {
  endpoints: { organizationId?: string; url: string; serverKind?: "managed" }[];
  keyPepper?: string | null;
  /** The reader password variables; by default each organisation has its own. */
  readerPasswords?: Record<string, string>;
  /** The `LWQL_PRIVATE_KEY_MAP__` variables; none by default, so every organisation is postgres. */
  keyMapVariables?: Record<string, string>;
  /** The `LWQL_PRIVATE_POSTGRES_URL__` variables. */
  postgresVariables?: Record<string, string>;
  converge?: (plan: LwqlConvergencePlan) => Promise<void>;
  shared?: LwqlConvergencePlan;
}) {
  const ownPasswords: Record<string, string> = {};
  for (const { organizationId, url } of endpoints) {
    if (organizationId) {
      readerByUrl.set(url, privateReaderOf({ keyPepper: PEPPER, organizationId }).username);
      ownPasswords[`LWQL_PRIVATE_READER_PASSWORD__label__${organizationId}`] =
        ownPasswordOf(organizationId);
    }
  }
  const converged = vi.fn(converge);
  return {
    converged,
    done: provisionLwqlPrivateTargets({
      endpoints,
      sharedUrl: SHARED_URL,
      keyPepper: keyPepper ?? undefined,
      readerPasswords: readerPasswordsOf(readerPasswords ?? ownPasswords),
      keyMapModes: parsePrivateKeyMapModes({ source: keyMapVariables, nameOf: privateRouteNameOf }),
      postgresLogins: parsePrivatePostgresLogins({
        source: postgresVariables,
        nameOf: privateRouteNameOf,
      }),
      shared,
      converge: converged,
    }),
  };
}

beforeEach(() => {
  logCalls.length = 0;
  policyChecks.length = 0;
  policyRows.n = 1;
  readerStorage.value = "users_xml";
});

describe("given a private ClickHouse route for each of two organisations", () => {
  /** @scenario "Each private ClickHouse is provisioned with its own derived reader" */
  it("converges each server in its own database as that organisation's reader, on the router's tenant setting", async () => {
    const { converged, done } = run({
      endpoints: [
        { organizationId: "org-acme", url: ADMIN_URL },
        { organizationId: "org-other", url: OTHER_URL },
      ],
    });
    await done;

    const plans = converged.mock.calls.map(([plan]) => plan);
    expect(plans.map((plan) => plan.names.database)).toEqual(["acme_db", "other_db"]);
    expect(plans.map((plan) => plan.names.restrictedUser)).toEqual([
      privateReaderOf({ keyPepper: PEPPER, organizationId: "org-acme" }).username,
      privateReaderOf({ keyPepper: PEPPER, organizationId: "org-other" }).username,
    ]);
    expect(plans[0]?.names.tenantSetting).toBe("custom_lwql_key_hash");
    expect(plans[0]?.sourceDatabase()).toBe("acme_db");
  });
});

describe("given a private ClickHouse whose admin user the route URL carries", () => {
  /** @scenario "Provisioning never creates, replaces or alters the route URL's own user" */
  it("writes statements for the derived reader only, never the admin's name or password", async () => {
    const { converged, done } = run({
      endpoints: [{ organizationId: "org-acme", url: ADMIN_URL }],
    });
    await done;

    const [plan] = converged.mock.calls[0] ?? [];
    if (plan?.request.complete !== true) throw new Error("the plan carries a complete request");
    const statements = LangWatchQLSelfProvisioningService.create().clickHouseStatements({
      names: plan.names,
      restrictedPassword: plan.request.connection.password,
      sourceDatabase: plan.sourceDatabase(),
      postgres: { endpoint: plan.request.endpoint, readerPassword: "" },
      schema: plan.schema,
      externalCollection: "lwql_postgres",
      postgresKeyMap: true,
    });
    const users = statements.filter((statement) => /^(CREATE|ALTER) USER/.test(statement));

    // Created when absent, then altered in place: both name the derived reader alone.
    expect(users).toHaveLength(2);
    for (const statement of users) expect(statement).toContain(plan.names.restrictedUser);
    const all = statements.join("\n");
    expect(all).not.toContain("route-admin");
    expect(all).not.toContain("route-admin-pw");
    expect(all).not.toContain("shared-lwql-password");
  });
});

describe("given two organisations whose routes name one server and database", () => {
  /** @scenario "A second organization on a private database claimed in the same run is refused and warned" */
  it("converges it once for the first organisation in id order and warns for the other", async () => {
    const { converged, done } = run({
      endpoints: [
        { organizationId: "org-b", url: "https://other-admin:pw@ACME.invalid:8443/acme_db?x=1" },
        { organizationId: "org-a", url: ADMIN_URL },
      ],
    });
    await done;

    expect(converged).toHaveBeenCalledTimes(1);
    const [plan] = converged.mock.calls[0] ?? [];
    expect(plan?.names.database).toBe("acme_db");
    expect(plan?.names.restrictedUser).toBe(
      privateReaderOf({ keyPepper: PEPPER, organizationId: "org-a" }).username,
    );
    const warning = logCalls.find((call) => call.level === "warn");
    expect(warning?.fields).toMatchObject({ organizationId: "org-b", owner: "org-a" });
    expect(JSON.stringify(logCalls)).not.toContain("other-admin");
  });

  /** @scenario "A second organization on a private database claimed in the same run is refused and warned" */
  it("converges one organisation's route listed twice once, with no warning", async () => {
    const { converged, done } = run({
      endpoints: [
        { organizationId: "org-a", url: ADMIN_URL },
        { organizationId: "org-a", url: ADMIN_URL },
      ],
    });
    await done;

    expect(converged).toHaveBeenCalledTimes(1);
    expect(logCalls.filter((call) => call.level === "warn")).toEqual([]);
  });
});

describe("given a private route naming the shared server's own database", () => {
  /** @scenario "A private route naming a shared server's origin is refused and warned" */
  it("refuses it however the URL is spelt, converges nothing and warns naming the organisation", async () => {
    const { converged, done } = run({
      endpoints: [
        { organizationId: "org-shared", url: "HTTP://admin:pw@SHARED.invalid:8123/langwatch?x=1" },
      ],
    });
    await done;

    expect(converged).not.toHaveBeenCalled();
    expect(logCalls.find((call) => call.level === "warn")?.fields).toMatchObject({
      organizationId: "org-shared",
    });
  });

  /** @scenario "A private route naming a shared server's origin is refused and warned" */
  it("refuses another database on the shared server's origin too", async () => {
    const { converged, done } = run({
      endpoints: [
        { organizationId: "org-a", url: "http://admin:pw@shared.invalid:8123/analytics" },
      ],
    });
    await done;

    expect(converged).not.toHaveBeenCalled();
    expect(logCalls.find((call) => call.level === "warn")?.fields).toMatchObject({
      organizationId: "org-a",
    });
  });

  /** @scenario "A private route naming a shared server's origin is refused and warned" */
  it("refuses a route on the LangWatchQL connection's origin when that is set apart", async () => {
    const apart: LwqlConvergencePlan = {
      ...SHARED_PLAN,
      request: {
        ...SHARED_PLAN.request,
        connection: { ...SHARED_PLAN.request.connection, url: "http://lwql.invalid:8123" },
      },
    };
    const { converged, done } = run({
      endpoints: [{ organizationId: "org-a", url: "http://admin:pw@LWQL.invalid:8123/analytics" }],
      shared: apart,
    });
    await done;

    expect(converged).not.toHaveBeenCalled();
  });
});

describe("given a route whose database name is not a plain identifier", () => {
  /** @scenario "A private route naming a shared server's origin is refused and warned" */
  it("refuses it before any statement or query, and warns without the URL", async () => {
    const { converged, done } = run({
      endpoints: [{ organizationId: "org-a", url: "https://admin:pw@acme.invalid/acme'db" }],
    });
    await done;

    expect(converged).not.toHaveBeenCalled();
    expect(policyChecks).toEqual([]);
    expect(JSON.stringify(logCalls)).not.toContain("acme.invalid");
  });
});

describe("given a private ClickHouse whose admin lacks a grant", () => {
  /** @scenario "A private ClickHouse that cannot be provisioned warns and leaves the rest running" */
  it("warns without the URL or passwords, still converges the others, and does not throw", async () => {
    const refusal = Object.assign(
      new Error(`Not enough privileges at ${ADMIN_URL} (route-admin-pw)`),
      { code: "497", type: "ACCESS_DENIED" },
    );
    const { converged, done } = run({
      endpoints: [
        { organizationId: "org-acme", url: ADMIN_URL },
        { organizationId: "org-other", url: OTHER_URL },
      ],
      converge: async (plan) => {
        if (plan.names.database === "acme_db") throw refusal;
      },
    });

    await expect(done).resolves.toEqual(["org-other"]);

    expect(converged).toHaveBeenCalledTimes(2);
    const warning = logCalls.find((call) => call.level === "warn");
    expect(warning?.fields).toMatchObject({ organizationId: "org-acme" });
    const logged = JSON.stringify(logCalls);
    expect(logged).not.toContain("route-admin-pw");
    expect(logged).not.toContain("acme.invalid");
  });
});

describe("given a private route and no key pepper", () => {
  /** @scenario "Private provisioning is skipped without a key pepper" */
  it("touches no private server and says why", async () => {
    const { converged, done } = run({
      endpoints: [{ organizationId: "org-acme", url: ADMIN_URL }],
      keyPepper: null,
      readerPasswords: {},
    });
    await done;

    expect(converged).not.toHaveBeenCalled();
    expect(logCalls.some((call) => call.level === "warn")).toBe(true);
  });

  /** @scenario "A private ClickHouse's reader signs in with the instance's own password where one is set" */
  it("still provisions an organisation that has its own reader password, and skips one without", async () => {
    const { converged, done } = run({
      endpoints: [
        { organizationId: "org-acme", url: ADMIN_URL },
        { organizationId: "org-other", url: OTHER_URL },
      ],
      keyPepper: null,
      readerPasswords: {
        "LWQL_PRIVATE_READER_PASSWORD__acme__org-acme": ownPasswordOf("org-acme"),
      },
    });
    await done;

    expect(converged).toHaveBeenCalledTimes(1);
    const [plan] = converged.mock.calls[0] ?? [];
    expect(plan?.request.connection.password).toBe(ownPasswordOf("org-acme"));
    const warnings = logCalls.filter((call) => call.level === "warn");
    expect(warnings.map((call) => call.fields)).toEqual([{ organizationId: "org-other" }]);
  });
});

describe("given a private route and the organisation's own reader password", () => {
  /** @scenario "A private ClickHouse's reader signs in with the instance's own password where one is set" */
  it("provisions the reader with that password, never the key pepper's, and warns of no fallback", async () => {
    const { converged, done } = run({
      endpoints: [{ organizationId: "org-acme", url: ADMIN_URL }],
    });
    await done;

    const [plan] = converged.mock.calls[0] ?? [];
    const derived = privateReaderOf({ keyPepper: PEPPER, organizationId: "org-acme" });
    expect(plan?.request.connection.password).toBe(ownPasswordOf("org-acme"));
    expect(plan?.request.connection.username).toBe(derived.username);
    expect(JSON.stringify(plan)).not.toContain(derived.password);
    expect(logCalls.filter((call) => call.level === "warn")).toEqual([]);
  });
});

describe("given a private route with no reader password of its own", () => {
  /** @scenario "Without its own password a private reader falls back to the key pepper and warns" */
  it("provisions the reader derived from the key pepper and warns naming the organisation and the variable", async () => {
    const { converged, done } = run({
      endpoints: [{ organizationId: "org-acme", url: ADMIN_URL }],
      readerPasswords: {},
    });
    await done;

    const [plan] = converged.mock.calls[0] ?? [];
    const derived = privateReaderOf({ keyPepper: PEPPER, organizationId: "org-acme" });
    expect(plan?.request.connection.password).toBe(derived.password);
    const [warning] = logCalls.filter((call) => call.level === "warn");
    expect(warning?.fields).toEqual({ organizationId: "org-acme" });
    expect(String(warning?.message)).toContain(
      "LWQL_PRIVATE_READER_PASSWORD__<label>__<organizationId>",
    );
    expect(JSON.stringify(logCalls)).not.toContain(derived.password);
    expect(JSON.stringify(logCalls)).not.toContain(PEPPER);
  });
});

describe("given a private route whose reader password variable is blank", () => {
  /** @scenario "A blank or doubled private reader password is refused, never derived" */
  it("converges nothing for it and warns naming the variable, though a key pepper is set", async () => {
    const { converged, done } = run({
      endpoints: [{ organizationId: "org-acme", url: ADMIN_URL }],
      readerPasswords: { "LWQL_PRIVATE_READER_PASSWORD__acme__org-acme": "   " },
    });
    await done;

    expect(converged).not.toHaveBeenCalled();
    const [warning] = logCalls.filter((call) => call.level === "warn");
    expect(warning?.fields).toEqual({
      organizationId: "org-acme",
      variable: "LWQL_PRIVATE_READER_PASSWORD__acme__org-acme",
    });
  });
});

describe("given a private ClickHouse provisioned without error", () => {
  /** @scenario "A private ClickHouse with a source table not policed for the reader after provisioning warns" */
  it("checks the reader's policies on the source tables, warning only when one is unguarded", async () => {
    policyRows.n = 0;
    await run({ endpoints: [{ organizationId: "org-acme", url: ADMIN_URL }] }).done;
    expect(logCalls.filter((call) => call.level === "warn")).toHaveLength(1);

    const [check] = policyChecks;
    expect(check?.tables).toContain("acme_db.trace_summaries");
    expect(check?.tables).toContain("acme_db.lwql_project_keys");

    logCalls.length = 0;
    policyRows.n = 2;
    await run({ endpoints: [{ organizationId: "org-acme", url: ADMIN_URL }] }).done;
    expect(logCalls.filter((call) => call.level === "warn")).toHaveLength(1);

    logCalls.length = 0;
    policyRows.n = 1;
    await run({ endpoints: [{ organizationId: "org-acme", url: ADMIN_URL }] }).done;
    expect(logCalls.filter((call) => call.level === "warn")).toHaveLength(0);
  });
});

/**
 * A private repository holding what `available` says, recording the statements it is given.
 * A read through the collection fails unless the caller answers it; other methods throw.
 */
function repositoryHolding({
  available,
  queryRows = async () => [],
}: {
  available: string[];
  queryRows?: LangWatchQLProvisioningRepository["queryRows"];
}) {
  const statements: string[] = [];
  const repository = createApiFixture<LangWatchQLProvisioningRepository>(
    {
      readCollectionState: async () => ({ available, bound: {} }),
      probePostgresCollection: async () => {
        throw new Error("Unknown named collection");
      },
      inventoryConfigStore: async () => [],
      queryRows,
      runStatements: async (input) => {
        statements.push(...input.statements);
        return { skipped: [] };
      },
      close: async () => undefined,
    },
    "PrivateRepository",
  );
  return { repository, statements };
}

describe("given a private ClickHouse that mounts its own lwql_postgres collection", () => {
  /** @scenario "A private ClickHouse binds its views to its own lwql_postgres and never carries the shared Postgres password" */
  it("binds the engine tables to it, and writes no collection and no shared Postgres password", async () => {
    const { repository, statements } = repositoryHolding({ available: ["lwql_postgres"] });
    const plan = {
      ...SHARED_PLAN,
      names: { ...SHARED_PLAN.names, database: "acme_db" },
      sourceDatabase: () => "acme_db",
    };

    await convergeLwqlPrivateRepository({ repository, plan });

    const all = statements.join("\n");
    expect(statements.length).toBeGreaterThan(0);
    expect(all).toContain("lwql_postgres");
    expect(all).not.toMatch(/NAMED COLLECTION/);
    expect(all).not.toContain("pg-reader-password");
  });
});

describe("given a private ClickHouse without a lwql_postgres collection", () => {
  /**
   * @scenario "A private ClickHouse without lwql_postgres is left unprovisioned and warns"
   * @scenario "A failed read through the collection stops setup with the absent-collection error"
   */
  it("warns once, naming the organisation and the missing collection, and still resolves", async () => {
    const cause = Object.assign(new Error("boom"), { code: "ECONNREFUSED" });
    const { done } = run({
      endpoints: [{ organizationId: "org-acme", url: ADMIN_URL }],
      converge: async () => {
        throw new LwqlPrivateCollectionAbsentError({ collection: "lwql_postgres", cause });
      },
    });
    await done;

    const warnings = logCalls.filter((call) => call.level === "warn");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.fields).toMatchObject({
      organizationId: "org-acme",
      cause: expect.objectContaining({ systemCode: "ECONNREFUSED" }),
    });
    expect(String(warnings[0]?.message)).toContain("lwql_postgres");
    expect(String(warnings[0]?.message)).toMatch(
      /absent.*Postgres unreachable or refusing the login/,
    );
    expect(JSON.stringify(warnings)).not.toContain("boom");
  });

  /** @scenario "A private ClickHouse without lwql_postgres is left unprovisioned and warns" */
  it("runs no statement and raises the named error, leaving the one warning to the caller", async () => {
    const { repository, statements } = repositoryHolding({ available: [] });
    const plan = {
      ...SHARED_PLAN,
      names: { ...SHARED_PLAN.names, database: "acme_db" },
      sourceDatabase: () => "acme_db",
    };

    const outcome = convergeLwqlPrivateRepository({ repository, plan });

    await expect(outcome).rejects.toThrow("named collection absent");
    await expect(outcome).rejects.toHaveProperty("cause.message", "Unknown named collection");
    expect(statements).toEqual([]);
    expect(logCalls.filter((call) => call.level === "warn")).toEqual([]);
  });
});

/** A private server as its system tables answer: host count, database engine, reader storage. */
function serverAnswering({
  hosts = 2,
  engine = "Replicated",
  storages = [],
}: {
  hosts?: number;
  engine?: string;
  storages?: readonly string[];
}) {
  const queried: string[] = [];
  const held = repositoryHolding({
    available: ["lwql_postgres"],
    queryRows: async (sql) => {
      queried.push(sql);
      if (sql.includes("system.clusters")) return [{ host_count: String(hosts) }];
      if (sql.includes("system.replicas")) return [{ max_total_replicas: String(hosts) }];
      if (sql.includes("system.databases")) return [{ engine }];
      if (sql.includes("system.users")) return storages.map((storage) => ({ storage }));
      return [];
    },
  });
  return { ...held, queried };
}

const PRIVATE_PLAN = {
  ...SHARED_PLAN,
  names: {
    ...SHARED_PLAN.names,
    database: "acme_db",
    restrictedUser: "langwatch_lwql_0123456789ab",
    settingsProfile: "langwatch_lwql_0123456789ab_profile",
    keyMapTable: "lwql_project_keys",
  },
  sourceDatabase: () => "acme_db",
  schema: "lwql_scoped",
};

const ACCESS_ENTITY =
  /^(CREATE (SETTINGS PROFILE|USER|ROLE|ROW POLICY|QUOTA)|ALTER (SETTINGS PROFILE|USER)|GRANT|REVOKE) /;

describe("given a rendered access model and a two-replica private ClickHouse", () => {
  /** @scenario "In rendered mode a private ClickHouse gets its views and engine tables but no access entity" */
  it("writes no access entity, asks no cluster guard, and binds the key map and engine tables to lwql_postgres", async () => {
    const { repository, statements, queried } = serverAnswering({});

    await convergeLwqlPrivateRepository({ repository, plan: { ...PRIVATE_PLAN, settings: {} } });

    expect(statements.filter((statement) => ACCESS_ENTITY.test(statement))).toEqual([]);
    expect(queried.some((sql) => sql.includes("system.user_directories"))).toBe(false);
    const all = statements.join("\n");
    expect(all).toContain(
      "CREATE OR REPLACE TABLE acme_db.lwql_project_keys (KeyHash String, TenantId String) " +
        "ENGINE = PostgreSQL(lwql_postgres, table='lwql_project_keys', schema='lwql_scoped')",
    );
    expect(all).toMatch(/CREATE OR REPLACE VIEW acme_db\.traces/);
    expect(all).not.toMatch(/NAMED COLLECTION/);
  });
});

describe("given a rendered access model and a two-host private ClickHouse whose database is not Replicated", () => {
  /** @scenario "In rendered mode a private ClickHouse of several hosts whose database is not Replicated is not converged" */
  it("runs no statement and raises the named error with the database and its engine", async () => {
    const { repository, statements } = serverAnswering({ engine: "Atomic" });

    const refusal = await convergeLwqlPrivateRepository({
      repository,
      plan: { ...PRIVATE_PLAN, settings: {} },
    }).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(LwqlPrivateDatabaseNotReplicatedError);
    expect(refusal).toMatchObject({ database: "acme_db", engine: "Atomic", hostCount: 2 });
    expect(statements).toEqual([]);
  });

  /** @scenario "In rendered mode a private ClickHouse of several hosts whose database is not Replicated is not converged" */
  it("warns naming the organisation, the database and its engine, and skips the isolation check", async () => {
    const { done } = run({
      endpoints: [{ organizationId: "org-acme", url: ADMIN_URL }],
      converge: async () => {
        throw new LwqlPrivateDatabaseNotReplicatedError({
          database: "acme_db",
          engine: "Atomic",
          hostCount: 2,
        });
      },
    });
    await done;

    const warnings = logCalls.filter((call) => call.level === "warn");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.fields).toMatchObject({
      organizationId: "org-acme",
      database: "acme_db",
      engine: "Atomic",
    });
    expect(String(warnings[0]?.message)).toContain("Replicated");
    expect(policyChecks).toEqual([]);
  });
});

describe("given a private ClickHouse whose replicas its widest cluster does not reach", () => {
  /** @scenario "A private ClickHouse reporting more replicas than its widest cluster reaches is refused before any read" */
  it("warns naming the organisation, the replica count and the hosts reached", async () => {
    const { done } = run({
      endpoints: [{ organizationId: "org-acme", url: ADMIN_URL }],
      converge: async () => {
        throw new LwqlPrivateReplicasUnreachableError({ replicaCount: 3, reached: 2 });
      },
    });
    await done;

    const warnings = logCalls.filter((call) => call.level === "warn");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.fields).toEqual({
      organizationId: "org-acme",
      replicaCount: 3,
      reached: 2,
    });
    expect(String(warnings[0]?.message)).toContain(
      "system.replicas reports more replicas than any cluster holding this host reaches",
    );
    expect(policyChecks).toEqual([]);
  });
});

describe("given a managed private server whose database has another reader", () => {
  /** @scenario "The upgrade says which reader to drop" */
  it("warns naming the organisation, the database and the other reader", async () => {
    const { done } = run({
      endpoints: [{ organizationId: "org-acme", url: ADMIN_URL, serverKind: "managed" }],
      converge: async () => {
        throw new LwqlManagedServerOtherReaderError("acme_db", ["langwatch_lwql_0123456789ab"]);
      },
    });
    await done;

    const warnings = logCalls.filter((call) => call.level === "warn");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.fields).toEqual({
      organizationId: "org-acme",
      database: "acme_db",
      readers: ["langwatch_lwql_0123456789ab"],
    });
    expect(String(warnings[0]?.message)).toContain("already has another reader; drop that user");
    expect(policyChecks).toEqual([]);
  });
});

describe("given a managed private server and a PostgreSQL login that lacks its server's role", () => {
  /** @scenario "A PostgreSQL login without the role of its server is refused" */
  it("warns naming the organisation, the login's variable and the role to grant", async () => {
    const { done } = run({
      endpoints: [{ organizationId: "org-acme", url: ADMIN_URL, serverKind: "managed" }],
      converge: async ({ postgresRole: role = "" }) => {
        throw new LwqlManagedPostgresLoginError({
          gap: "roleless",
          target: { collection: "lwql_postgres_acme_db", role },
          cause: new Error("no direct member"),
        });
      },
    });
    await done;

    const warnings = logCalls.filter((call) => call.level === "warn");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.fields).toMatchObject({
      organizationId: "org-acme",
      variable: "LWQL_PRIVATE_POSTGRES_URL__<label>__org-acme",
      collection: "lwql_postgres_acme_db",
      role: `lwql_org_${createHash("md5").update("org-acme").digest("hex")}`,
    });
    expect(String(warnings[0]?.message)).toContain("no direct member of the named role");
    expect(policyChecks).toEqual([]);
  });
});

describe("given a rendered access model and a private ClickHouse holding a SQL-created reader", () => {
  /** @scenario "In rendered mode a private ClickHouse holding a SQL-created reader is not converged" */
  it.each(["local_directory", "replicated", "custom_sql_store"])(
    "runs no statement when the reader is held in %s",
    async (storage) => {
      const { repository, statements } = serverAnswering({ hosts: 1, storages: [storage] });

      const refusal = await convergeLwqlPrivateRepository({
        repository,
        plan: { ...PRIVATE_PLAN, settings: {} },
      }).catch((error: unknown) => error);

      expect(refusal).toBeInstanceOf(LwqlPrivateStaleSqlReaderError);
      expect(refusal).toMatchObject({ reader: PRIVATE_PLAN.names.restrictedUser, storage });
      expect(statements).toEqual([]);
    },
  );

  /** @scenario "In rendered mode a private ClickHouse holding a SQL-created reader is not converged" */
  it("refuses when a SQL store is listed after the users.d entry", async () => {
    const { repository, statements } = serverAnswering({
      hosts: 1,
      storages: ["users_xml", "local_directory"],
    });

    const refusal = await convergeLwqlPrivateRepository({
      repository,
      plan: { ...PRIVATE_PLAN, settings: {} },
    }).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(LwqlPrivateStaleSqlReaderError);
    expect(refusal).toMatchObject({ storage: "local_directory" });
    expect(statements).toEqual([]);
  });

  /** @scenario "In rendered mode a private ClickHouse holding a SQL-created reader is not converged" */
  it("converges a server whose reader comes from its users.d file", async () => {
    const { repository, statements } = serverAnswering({ hosts: 1, storages: ["users_xml"] });

    await convergeLwqlPrivateRepository({ repository, plan: { ...PRIVATE_PLAN, settings: {} } });

    expect(statements.length).toBeGreaterThan(0);
  });

  /** @scenario "In rendered mode a private ClickHouse holding a SQL-created reader is not converged" */
  it("warns naming the reader and its storage, never a password, and says to drop it", async () => {
    const reader = privateReaderOf({ keyPepper: PEPPER, organizationId: "org-acme" });
    const { done } = run({
      endpoints: [{ organizationId: "org-acme", url: ADMIN_URL }],
      converge: async () => {
        throw new LwqlPrivateStaleSqlReaderError({
          reader: reader.username,
          storage: "local_directory",
        });
      },
    });
    await done;

    const warnings = logCalls.filter((call) => call.level === "warn");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.fields).toMatchObject({
      organizationId: "org-acme",
      reader: reader.username,
      storage: "local_directory",
    });
    expect(String(warnings[0]?.message)).toContain("drop that user");
    const logged = JSON.stringify(logCalls);
    expect(logged).not.toContain(reader.password);
    expect(logged).not.toContain("route-admin-pw");
  });
});

describe("given a rendered private ClickHouse that does not hold the reader yet", () => {
  /** @scenario "A rendered private ClickHouse whose reader is not loaded yet says so, not that it is not isolated" */
  it("warns that the reader is not loaded yet, never that the server is not isolated", async () => {
    readerStorage.value = null;
    policyRows.n = 0;

    await run({ endpoints: [{ organizationId: "org-acme", url: ADMIN_URL }] }).done;

    const warnings = logCalls.filter((call) => call.level === "warn");
    expect(warnings).toHaveLength(1);
    expect(String(warnings[0]?.message)).toContain("not loaded yet");
    expect(String(warnings[0]?.message)).not.toContain("not isolated");
    expect(policyChecks).toEqual([]);
  });

  /** @scenario "A rendered private ClickHouse whose reader is not loaded yet says so, not that it is not isolated" */
  it("keeps the not-isolated warning in sql mode, where the upgrade created the reader", async () => {
    readerStorage.value = null;
    policyRows.n = 0;
    const shared = { ...SHARED_PLAN, settings: { LWQL_ACCESS_MODEL_MODE: "sql" } };

    await run({ endpoints: [{ organizationId: "org-acme", url: ADMIN_URL }], shared }).done;

    const warnings = logCalls.filter((call) => call.level === "warn");
    expect(warnings).toHaveLength(1);
    expect(String(warnings[0]?.message)).toContain("not isolated");
  });
});

describe("given a sql access model and a private ClickHouse", () => {
  /** @scenario "In sql mode a private ClickHouse keeps the SQL access entities and the cluster guard" */
  it("refuses a two-replica server without replicated access storage before any statement", async () => {
    const { repository, statements } = serverAnswering({});
    const plan = { ...PRIVATE_PLAN, settings: { LWQL_ACCESS_MODEL_MODE: "sql" } };

    await expect(convergeLwqlPrivateRepository({ repository, plan })).rejects.toThrow(
      /multi-host cluster/,
    );
    expect(statements).toEqual([]);
  });

  /** @scenario "In sql mode a private ClickHouse keeps the SQL access entities and the cluster guard" */
  it("creates the reader, its profile, row policies and grants by statement on a single host", async () => {
    const { repository, statements } = repositoryHolding({ available: ["lwql_postgres"] });
    const plan = { ...PRIVATE_PLAN, settings: { LWQL_ACCESS_MODEL_MODE: "sql" } };

    await convergeLwqlPrivateRepository({ repository, plan });

    const user = PRIVATE_PLAN.names.restrictedUser;
    expect(statements.some((s) => s.startsWith(`CREATE USER IF NOT EXISTS ${user} `))).toBe(true);
    expect(statements.some((s) => s.startsWith(`ALTER USER ${user} `))).toBe(true);
    expect(statements.some((s) => s.startsWith("CREATE SETTINGS PROFILE IF NOT EXISTS"))).toBe(
      true,
    );
    expect(statements.some((s) => s.startsWith("CREATE ROW POLICY OR REPLACE"))).toBe(true);
    expect(statements.some((s) => /^GRANT SELECT[\s\S]* WITH REPLACE OPTION$/.test(s))).toBe(true);
  });
});

const PRIVATE_NAMES = {
  database: "acme_db",
  restrictedUser: "langwatch_lwql_0123456789ab",
  settingsProfile: "langwatch_lwql_0123456789ab_profile",
  keyMapTable: "lwql_project_keys",
  tenantSetting: "custom_lwql_key_hash",
};

function statementsFor({ privateServer }: { privateServer: boolean }): string[] {
  return LangWatchQLSelfProvisioningService.create().clickHouseStatements({
    names: privateServer ? PRIVATE_NAMES : SHARED_PLAN.names,
    restrictedPassword: "reader-password",
    sourceDatabase: privateServer ? "acme_db" : "langwatch",
    postgres: { endpoint: SHARED_PLAN.request.endpoint, readerPassword: "" },
    schema: privateServer ? "lwql_scoped" : "public",
    ...(privateServer ? { externalCollection: "lwql_postgres", postgresKeyMap: true } : {}),
  });
}

describe("given the plan for a private ClickHouse", () => {
  /** @scenario "A private ClickHouse reads its key map from Postgres through lwql_postgres" */
  it("makes the key map a PostgreSQL-engine table over the scoped project keys", () => {
    const all = statementsFor({ privateServer: true }).join("\n");

    expect(all).toContain(
      "CREATE OR REPLACE TABLE acme_db.lwql_project_keys (KeyHash String, TenantId String) " +
        "ENGINE = PostgreSQL(lwql_postgres, table='lwql_project_keys', schema='lwql_scoped')",
    );
    expect(all).not.toContain("lwql_api_key_tenant_map");
    expect(all).not.toMatch(/MergeTree/);
  });

  /** @scenario "A private ClickHouse reads its key map from Postgres through lwql_postgres" */
  it("polices every source table and the key map for the reader alone, each tenant policy reading the engine table", () => {
    const policies = statementsFor({ privateServer: true }).filter((statement) =>
      statement.startsWith("CREATE ROW POLICY"),
    );
    const guarded = policies.map((policy) => /ON (\S+)/.exec(policy)?.[1]);
    // ADR-272: a policy admitting no row hides the reader's own query log.
    expect(guarded).toContain("system.user_query_log");
    const sourceGuarded = guarded.filter((table) => !table?.startsWith("system."));
    const expected = [
      ...LangWatchQLSelfProvisioningService.create().policedTables({
        names: PRIVATE_NAMES,
        sourceDatabase: "acme_db",
      }),
      "acme_db.lwql_project_keys",
    ];

    const byName = (a: string | undefined, b: string | undefined) =>
      (a ?? "").localeCompare(b ?? "");
    expect([...new Set(sourceGuarded)].toSorted(byName)).toEqual(
      [...new Set(expected)].toSorted(byName),
    );
    expect(new Set(guarded).size).toBe(guarded.length);
    for (const policy of policies) {
      expect(policy).toMatch(new RegExp(`TO ${PRIVATE_NAMES.restrictedUser}$`));
      expect(policy).not.toMatch(/USING\s+(1|true)\b/i);
    }
    const tenantPolicies = policies.filter((statement) => statement.includes("IN (SELECT any("));
    expect(tenantPolicies.length).toBeGreaterThan(0);
    for (const policy of tenantPolicies) expect(policy).toContain("FROM acme_db.lwql_project_keys");
  });

  /** @scenario "No provisioning statement sent to a private ClickHouse carries a capability" */
  it("sends no insert and no capability value, only the reader's own password hash", () => {
    const sent = statementsFor({ privateServer: true });
    const readerHash = createHash("sha256").update("reader-password").digest("hex");

    expect(sent.filter((statement) => /^INSERT/i.test(statement))).toEqual([]);
    const hashes = sent.flatMap(
      (statement) => statement.match(/(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/gi) ?? [],
    );
    expect(new Set(hashes)).toEqual(new Set([readerHash]));
    const createUser = sent.find((statement) => statement.startsWith("CREATE USER")) ?? "";
    expect(createUser).toContain(`'${readerHash}'`);
    expect(sent.filter((statement) => /custom_lwql_key_hash\s*=\s*'[^']/.test(statement))).toEqual(
      [],
    );
  });
});

describe("given the plan for the shared ClickHouse", () => {
  /** @scenario "The shared ClickHouse keeps its local key-map table" */
  it("still creates the local MergeTree key map and reads it, with no project-keys table", () => {
    const all = statementsFor({ privateServer: false }).join("\n");

    expect(all).toContain("CREATE TABLE IF NOT EXISTS langwatch.lwql_api_key_tenant_map");
    expect(all).toContain("FROM langwatch.lwql_api_key_tenant_map");
    expect(all).not.toContain("lwql_project_keys");
  });
});

const warnings = () => logCalls.filter((call) => call.level === "warn");

describe("given a private route for a pushed and an unmarked organisation", () => {
  /** @scenario "The key map mode is read from the organisation's own variable, case-sensitively" */
  it("converges the pushed one in pushed mode and the other in postgres mode", async () => {
    const { converged, done } = run({
      endpoints: [
        { organizationId: "org-acme", url: ADMIN_URL },
        { organizationId: "org-other", url: OTHER_URL },
      ],
      keyMapVariables: { "LWQL_PRIVATE_KEY_MAP__label__org-acme": "pushed" },
    });
    await done;

    const plans = converged.mock.calls.map(([plan]) => plan);
    expect(plans.map((plan) => [plan.names.database, plan.keyMapMode])).toEqual([
      ["acme_db", "pushed"],
      ["other_db", "postgres"],
    ]);
    expect(plans.map((plan) => plan.names.keyMapTable)).toEqual([
      "lwql_project_keys",
      "lwql_project_keys",
    ]);
  });
});

describe("given a private route whose key map variable is not exactly pushed or postgres", () => {
  /** @scenario "The key map mode is read from the organisation's own variable, case-sensitively" */
  it("converges nothing for it, still converges the others, and warns naming only the variable", async () => {
    const variable = "LWQL_PRIVATE_KEY_MAP__label__org-acme";
    const { converged, done } = run({
      endpoints: [
        { organizationId: "org-acme", url: ADMIN_URL },
        { organizationId: "org-other", url: OTHER_URL },
      ],
      keyMapVariables: { [variable]: "Pushed-typo-value" },
    });
    await done;

    expect(converged.mock.calls.map(([plan]) => plan.names.database)).toEqual(["other_db"]);
    expect(policyChecks.map((check) => check.url)).toEqual([OTHER_URL]);
    const refusal = warnings().find((call) =>
      String(call.message).includes("whose key map variable"),
    );
    expect(refusal?.fields).toEqual({ organizationId: "org-acme", variables: [variable] });
    expect(JSON.stringify(logCalls)).not.toContain("Pushed-typo-value");
  });
});

describe("given a local key map on a managed server and on a self-run one", () => {
  /** @scenario "A local key map is for a managed server only" */
  it("converges the managed one with its login, and refuses the other by its variable", async () => {
    const { converged, done } = run({
      endpoints: [
        { organizationId: "org-acme", url: ADMIN_URL, serverKind: "managed" },
        { organizationId: "org-other", url: OTHER_URL },
      ],
      keyMapVariables: {
        "LWQL_PRIVATE_KEY_MAP__a__org-acme": "local",
        "LWQL_PRIVATE_KEY_MAP__b__org-other": "local",
      },
      postgresVariables: {
        "LWQL_PRIVATE_POSTGRES_URL__a__org-acme": "postgresql://reader:pw@pg.invalid:5432/app",
      },
    });
    await done;

    const plans = converged.mock.calls.map(([plan]) => plan);
    expect(plans.map(({ keyMapMode }) => keyMapMode)).toEqual(["local"]);
    expect(plans[0]?.names).toMatchObject({
      keyMapTable: "lwql_project_keys_local",
      isKeyMapVersioned: true,
      otherKeyMapTable: "lwql_project_keys",
    });
    expect(plans[0]?.postgresLogin?.user).toBe("reader");
    const refusal = warnings().find((call) => String(call.message).includes("key map is local"));
    expect(refusal?.fields).toEqual({
      organizationId: "org-other",
      variable: "LWQL_PRIVATE_KEY_MAP__<label>__org-other",
    });
  });
});

describe("given two key map variables naming one organisation", () => {
  /** @scenario "Two key map variables naming one organisation refuse it everywhere" */
  it("converges nothing for it, names both variables in one warning, and leaves the others", async () => {
    const { converged, done } = run({
      endpoints: [
        { organizationId: "org-acme", url: ADMIN_URL },
        { organizationId: "org-other", url: OTHER_URL },
      ],
      keyMapVariables: {
        "LWQL_PRIVATE_KEY_MAP__a__org-acme": "pushed",
        "LWQL_PRIVATE_KEY_MAP__b__org-acme": "pushed",
      },
    });
    await done;

    expect(converged.mock.calls.map(([plan]) => plan.names.database)).toEqual(["other_db"]);
    const refusals = warnings().filter((call) =>
      String(call.message).includes("whose key map variable"),
    );
    expect(refusals.map((call) => call.fields)).toEqual([
      {
        organizationId: "org-acme",
        variables: ["LWQL_PRIVATE_KEY_MAP__a__org-acme", "LWQL_PRIVATE_KEY_MAP__b__org-acme"],
      },
    ]);
  });
});

describe("given key map variables that name no organisation or one with no route", () => {
  /** @scenario "A key map variable naming no organisation, or one with no route, is ignored with a warning" */
  it("converges every routed organisation as if they were absent and warns naming each", async () => {
    const { converged, done } = run({
      endpoints: [{ organizationId: "org-acme", url: ADMIN_URL }],
      keyMapVariables: {
        LWQL_PRIVATE_KEY_MAP__label__: "pushed",
        "LWQL_PRIVATE_KEY_MAP__label__org-unrouted": "pushed",
      },
    });
    await done;

    expect(converged.mock.calls.map(([plan]) => plan.keyMapMode)).toEqual(["postgres"]);
    const ignored = warnings().filter((call) => String(call.message).includes("ignored"));
    expect(ignored.map((call) => call.fields)).toEqual([
      { variable: "LWQL_PRIVATE_KEY_MAP__label__" },
      {
        organizationId: "org-unrouted",
        variable: "LWQL_PRIVATE_KEY_MAP__<label>__org-unrouted",
      },
    ]);
  });
});

describe("given a managed private server beside a self-run one, and a rendered shared access model", () => {
  /**
   * @scenario "A managed server's access model is written through SQL whatever the shared mode is"
   * @scenario "The tenant setting is named per server"
   */
  it("plans SQL mode and the managed tenant setting for the managed server alone", async () => {
    const { converged, done } = run({
      endpoints: [
        { organizationId: "org-acme", url: ADMIN_URL, serverKind: "managed" },
        { organizationId: "org-other", url: OTHER_URL },
      ],
      shared: { ...SHARED_PLAN, settings: { LWQL_ACCESS_MODEL_MODE: "rendered" } },
    });
    await done;

    const [managed, selfRun] = converged.mock.calls.map(([plan]) => plan);
    expect(managed).toMatchObject({
      serverKind: "managed",
      settings: { LWQL_ACCESS_MODEL_MODE: "sql" },
      names: { tenantSetting: "SQL_api_key_hash" },
    });
    expect(selfRun).toMatchObject({
      serverKind: "self-run",
      settings: { LWQL_ACCESS_MODEL_MODE: "rendered" },
      names: { tenantSetting: "custom_lwql_key_hash" },
    });
  });
});

const PLACED_LOGIN = "postgresql://placed:placed-secret@pg.invalid:6432/langwatch";
const LOGIN_VARIABLE = "LWQL_PRIVATE_POSTGRES_URL__label__org-acme";

describe("given a managed private server with a PostgreSQL login of its own", () => {
  /** @scenario "A managed server's PostgreSQL login is read from its own variable" */
  it("plans that login for it, and none for the self-run server beside it", async () => {
    const { converged, done } = run({
      endpoints: [
        { organizationId: "org-acme", url: ADMIN_URL, serverKind: "managed" },
        { organizationId: "org-other", url: OTHER_URL },
      ],
      postgresVariables: { [LOGIN_VARIABLE]: PLACED_LOGIN },
    });
    await done;

    const [managed, selfRun] = converged.mock.calls.map(([plan]) => plan);
    expect(managed?.postgresLogin).toEqual({
      host: "pg.invalid",
      port: 6432,
      database: "langwatch",
      user: "placed",
      password: "placed-secret",
    });
    expect(selfRun?.postgresLogin).toBeUndefined();
    expect(JSON.stringify(logCalls)).not.toContain("placed-secret");
  });

  /** @scenario "A PostgreSQL login that cannot be read is refused by the name of its variable" */
  it("runs nothing on its server when the login cannot be read, and warns with the name alone", async () => {
    const { converged, done } = run({
      endpoints: [
        { organizationId: "org-acme", url: ADMIN_URL, serverKind: "managed" },
        { organizationId: "org-other", url: OTHER_URL },
      ],
      postgresVariables: { [LOGIN_VARIABLE]: `${PLACED_LOGIN}?sslmode=require` },
    });
    await done;

    expect(converged.mock.calls.map(([plan]) => plan.names.database)).toEqual(["other_db"]);
    expect(warnings().map((call) => call.fields)).toEqual([
      { organizationId: "org-acme", variables: [LOGIN_VARIABLE] },
    ]);
    expect(JSON.stringify(logCalls)).not.toMatch(/placed|pg\.invalid|sslmode=require/);
  });
});

describe("given a managed server that the upgrade reaches without TLS", () => {
  const inClear = ADMIN_URL.replace("https:", "http:");
  const provision = (postgresVariables: Record<string, string>) =>
    run({
      endpoints: [{ organizationId: "org-acme", url: inClear, serverKind: "managed" }],
      postgresVariables,
    });

  /** @scenario "A PostgreSQL login is never sent to a ClickHouse unencrypted" */
  it("runs nothing on it when it has a PostgreSQL login, and warns with the name alone", async () => {
    const { converged, done } = provision({ [LOGIN_VARIABLE]: PLACED_LOGIN });
    await done;

    expect(converged).not.toHaveBeenCalled();
    expect(warnings().map((call) => call.fields)).toEqual([
      { organizationId: "org-acme", variable: LOGIN_VARIABLE },
    ]);
    expect(JSON.stringify(logCalls)).not.toMatch(/placed|route-admin/);
  });

  /** @scenario "A PostgreSQL login is never sent to a ClickHouse unencrypted" */
  it("plans it as before when no login is set", async () => {
    const { converged, done } = provision({});
    await done;

    expect(converged).toHaveBeenCalledTimes(1);
  });
});

describe("given PostgreSQL logins that no server reads through", () => {
  /** @scenario "A PostgreSQL login that nothing uses is reported by name" */
  it("names each variable, and plans every server as if it were not set", async () => {
    const postgresVariables = Object.fromEntries(
      ["org-acme", "org-pushed", "org-unrouted", ""].map((id) => [
        `LWQL_PRIVATE_POSTGRES_URL__label__${id}`,
        PLACED_LOGIN,
      ]),
    );
    const { converged, done } = run({
      endpoints: [
        { organizationId: "org-acme", url: ADMIN_URL },
        { organizationId: "org-pushed", url: OTHER_URL, serverKind: "managed" },
      ],
      keyMapVariables: { "LWQL_PRIVATE_KEY_MAP__label__org-pushed": "pushed" },
      postgresVariables,
    });
    await done;

    expect(converged.mock.calls.map(([plan]) => plan.postgresLogin)).toEqual([
      undefined,
      undefined,
    ]);
    expect(warnings().map((call) => call.fields)).toEqual([
      { variable: "LWQL_PRIVATE_POSTGRES_URL__label__" },
      ...["org-acme", "org-pushed", "org-unrouted"].map((organizationId) => ({
        organizationId,
        variables: [`LWQL_PRIVATE_POSTGRES_URL__label__${organizationId}`],
      })),
    ]);
    expect(JSON.stringify(logCalls)).not.toContain("placed-secret");
  });
});

describe("given a managed private server with no PostgreSQL login anywhere", () => {
  /** @scenario "A managed server without a PostgreSQL login is refused before anything is written" */
  it("writes no statement on it, and warns naming the variable to set", async () => {
    vi.useFakeTimers();
    const { repository, statements } = repositoryHolding({ available: [] });
    try {
      const { done } = run({
        endpoints: [{ organizationId: "org-acme", url: ADMIN_URL, serverKind: "managed" }],
        converge: (plan) => convergeLwqlPrivateRepository({ repository, plan }),
      });
      await vi.advanceTimersByTimeAsync(30_000);

      expect(await done).toEqual([]);
      expect(statements).toEqual([]);
      expect(warnings().map((call) => call.fields)).toEqual([
        expect.objectContaining({
          organizationId: "org-acme",
          variable: "LWQL_PRIVATE_POSTGRES_URL__<label>__org-acme",
          collection: "lwql_postgres_acme_db",
        }),
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});
