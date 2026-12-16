/**
 * The task's private step: it runs after the shared converge, the project-keys copy is written on
 * every scoped converge, PostgreSQL is converged once however many private servers there are, and
 * a route variable that cannot be read never fails the upgrade.
 * @see specs/lwql/api.feature
 */
import type * as ClickHouseMigrations from "@langwatch/clickhouse-migrations";
import type * as Observability from "@langwatch/observability";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { LWQL_PROJECT_KEYS_VIEW } from "../../features/provisioning/rules/lwql-scoped-view.rules.ts";
import {
  LangWatchQLSelfProvisioningService,
  LwqlPrivateCollectionAbsentError,
} from "../../features/provisioning/services/langwatch-ql-self-provisioning.service.ts";
import { ClickHouseLangWatchQLProvisioningRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-provisioning.repository.ts";
import type { LwqlProvisioningDatabase } from "../../repositories/langwatch-ql-postgres.repository.ts";
import type { LangWatchQLProvisioningRepository } from "../../repositories/langwatch-ql-provisioning.repository.ts";
import { LwqlPrivateReplicasUnreachableError } from "../lwql-private-targets.task.ts";
import {
  convergeLwqlAccessModel,
  convergeLwqlPrivateClickHouse,
  convergeLwqlPrivateRepository,
  type LwqlConvergencePlan,
  LwqlProvisionTask,
} from "../lwql-provision.task.ts";

const { events, logCalls, readerPasswordsSeen, routeConfig } = vi.hoisted(() => ({
  events: [] as string[],
  readerPasswordsSeen: [] as { passwords: ReadonlyMap<string, string> }[],
  logCalls: [] as { level: string; fields: unknown; message: unknown }[],
  routeConfig: {
    endpoints: [] as { organizationId: string; url: string }[],
    malformed: false,
    sharedFails: false,
  },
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
vi.mock("@langwatch/clickhouse-migrations", async (importActual) => {
  const actual = await importActual<typeof ClickHouseMigrations>();
  return {
    ...actual,
    resolveClickHouseMigrationTaskConfig: () => {
      if (routeConfig.malformed) throw new TypeError("malformed route https://u:secret@x");
      return { privateEndpoints: routeConfig.endpoints };
    },
  };
});
vi.mock("../lwql-private-targets.task.ts", async (importActual) => ({
  ...(await importActual<object>()),
  provisionLwqlPrivateTargets: async ({
    endpoints,
    readerPasswords,
  }: {
    endpoints: readonly unknown[];
    readerPasswords: { passwords: ReadonlyMap<string, string> };
  }) => {
    events.push(`private:${endpoints.length}`);
    readerPasswordsSeen.push(readerPasswords);
  },
}));

const SOURCE = {
  LWQL_ACCESS_MODEL_MODE: "rendered",
  LWQL_CLICKHOUSE_PASSWORD: "restricted-pw",
  LWQL_POSTGRES_READER_PASSWORD: "reader-pw",
  CLICKHOUSE_URL: "http://admin:secret@clickhouse:8123/langwatch",
  DATABASE_URL: "postgresql://app:app@postgres:5432/app",
};

/** A PostgreSQL that records each statement it runs and answers every read with no rows. */
function recordingDatabase() {
  const ran: string[] = [];
  const database: LwqlProvisioningDatabase = {
    $executeRawUnsafe: async (statement) => {
      ran.push(statement);
      return 0;
    },
    $queryRawUnsafe: async () => [],
    $transaction: (fn) => fn({ $executeRawUnsafe: async () => 0 }),
  };
  return { ran, database };
}

/** A shared ClickHouse that accepts every statement and holds nothing, as a fresh server does. */
function emptyServer() {
  return ClickHouseLangWatchQLProvisioningRepository.create({
    statements: {
      command: async () => undefined,
      rows: async (sql) =>
        sql.includes("postgresql(") ? [{ name: "TenantId", type: "String" }] : [],
      insert: async () => undefined,
    },
  });
}

beforeEach(() => {
  events.length = 0;
  readerPasswordsSeen.length = 0;
  logCalls.length = 0;
  routeConfig.endpoints = [];
  routeConfig.malformed = false;
  routeConfig.sharedFails = false;
  vi.spyOn(ClickHouseLangWatchQLProvisioningRepository, "open").mockImplementation(() => {
    events.push("shared-clickhouse");
    if (routeConfig.sharedFails) throw new Error("the shared ClickHouse is not reachable");
    return emptyServer();
  });
});

const projectKeysStatements = (ran: readonly string[]) =>
  ran.filter((statement) => statement.includes(`"lwql_scoped"."${LWQL_PROJECT_KEYS_VIEW}"`));

describe("given two organisations on private ClickHouse servers", () => {
  /** @scenario "A private ClickHouse is provisioned after the shared one, and PostgreSQL runs once" */
  it("converges the shared server first, then runs the private step with both routes", async () => {
    routeConfig.endpoints = [
      { organizationId: "org-a", url: "https://a.invalid/a_db" },
      { organizationId: "org-b", url: "https://b.invalid/b_db" },
    ];
    const { database } = recordingDatabase();

    await LwqlProvisionTask.create({ database: () => database, source: SOURCE }).run({
      args: [],
      signal: new AbortController().signal,
    });

    expect(events[0]).toBe("shared-clickhouse");
    expect(events.at(-1)).toBe("private:2");
  });

  /** @scenario "Private provisioning waits for the shared converge and is skipped when it fails" */
  it("skips the private step with one warning when the shared converge did not complete", async () => {
    routeConfig.sharedFails = true;
    routeConfig.endpoints = [{ organizationId: "org-a", url: "https://a.invalid/a_db" }];
    const { database } = recordingDatabase();

    await LwqlProvisionTask.create({ database: () => database, source: SOURCE }).run({
      args: [],
      signal: new AbortController().signal,
    });

    expect(events.some((event) => event.startsWith("private"))).toBe(false);
    expect(
      logCalls.filter(
        (call) => call.level === "warn" && String(call.message).includes("shared converge"),
      ),
    ).toHaveLength(1);
  });
});

describe("given a reader password only the secrets chain holds", () => {
  /** @scenario "The upgrade and render tasks read private reader passwords through the secrets chain" */
  it("hands the private step the chain's password over the task environment's", async () => {
    routeConfig.endpoints = [{ organizationId: "org-a", url: "https://a.invalid/a_db" }];
    const { database } = recordingDatabase();
    const chained = "fake-chained-reader-password-0123456789";
    const lookupFamily = vi.fn(async (prefix: string) => new Map([[`${prefix}a__org-a`, chained]]));

    await LwqlProvisionTask.create({ database: () => database, source: SOURCE, lookupFamily }).run({
      args: [],
      signal: new AbortController().signal,
    });

    expect(lookupFamily).toHaveBeenCalledWith("LWQL_PRIVATE_READER_PASSWORD__");
    expect(readerPasswordsSeen.at(-1)?.passwords.get("org-a")).toBe(chained);
  });
});

describe("given a private server's ClickHouse converge", () => {
  /** @scenario "A private ClickHouse is provisioned after the shared one, and PostgreSQL runs once" */
  it("runs no PostgreSQL statement, so PostgreSQL is converged once per run, not per server", async () => {
    const { ran, database } = recordingDatabase();
    const repository = createApiFixture<LangWatchQLProvisioningRepository>({
      readCollectionState: async () => ({ available: ["lwql_postgres"], bound: {} }),
      inventoryConfigStore: async () => [],
      queryRows: async () => [],
      runStatements: async () => ({ skipped: [] }),
      close: async () => undefined,
    });

    await convergeLwqlPrivateClickHouse({
      database,
      plan: { ...planFor(), openRepository: () => repository },
    });

    expect(ran).toEqual([]);
  });
});

describe("given a route variable that cannot be read", () => {
  /** @scenario "A malformed private route variable warns and never fails the upgrade" */
  it("warns without the route text, finds no private server and still resolves", async () => {
    routeConfig.malformed = true;
    const { database } = recordingDatabase();

    await expect(
      LwqlProvisionTask.create({ database: () => database, source: SOURCE }).run({
        args: [],
        signal: new AbortController().signal,
      }),
    ).resolves.toBeUndefined();

    expect(events.at(-1)).toBe("private:0");
    expect(
      logCalls.some(
        (call) => call.level === "warn" && String(call.message).includes("could not be read"),
      ),
    ).toBe(true);
    expect(JSON.stringify(logCalls)).not.toContain("secret@x");
  });
});

type Probe = LangWatchQLProvisioningRepository["probePostgresCollection"];

/** A private server that hides its collection list; any other method or SQL throws by name. */
function hiddenListServer({
  probe,
  hostCount = "1",
  clusterName = "replicas_main",
  replicaCount = "0",
}: {
  probe: Probe;
  hostCount?: string;
  clusterName?: string;
  replicaCount?: string;
}) {
  const runStatementsCalls: unknown[] = [];
  const repository = createApiFixture<LangWatchQLProvisioningRepository>(
    {
      runStatements: async (input) => {
        runStatementsCalls.push(input);
        return { skipped: [] };
      },
      readCollectionState: async () => ({ available: [], bound: {} }),
      probePostgresCollection: probe,
      inventoryConfigStore: async () => [],
      queryRows: async (sql) => {
        if (sql.includes("system.clusters")) {
          return [{ cluster_name: clusterName, host_count: hostCount }];
        }
        if (sql.includes("system.replicas")) return [{ max_total_replicas: replicaCount }];
        if (sql.includes("system.users")) return [];
        if (sql.includes("system.databases")) return [{ engine: "Replicated" }];
        throw new Error(`HiddenListRepository.queryRows is not configured for: ${sql}`);
      },
      close: async () => undefined,
    },
    "HiddenListRepository",
  );
  return { repository, runStatementsCalls };
}

describe("given a private server that hides its named-collection list", () => {
  /** @scenario "A private ClickHouse that hides its named-collection list is proven by a read through the collection" */
  it("runs the private converge when the list is empty but the collection answers a read", async () => {
    const probe = vi.fn<Probe>(async () => undefined);
    const { repository, runStatementsCalls } = hiddenListServer({ probe });

    await expect(
      convergeLwqlPrivateRepository({ repository, plan: planFor() }),
    ).resolves.toBeUndefined();

    expect(probe).toHaveBeenCalledWith(
      expect.objectContaining({ collection: "lwql_postgres", schema: "lwql_scoped" }),
    );
    expect(runStatementsCalls).toHaveLength(1);
  });

  /** @scenario "A failed read through the collection stops setup with the absent-collection error" */
  it("stops with the absent-collection error and runs nothing when the read fails", async () => {
    const readError = new Error("Unknown named collection lwql_postgres");
    const { repository, runStatementsCalls } = hiddenListServer({
      probe: async () => {
        throw readError;
      },
    });

    const outcome = convergeLwqlPrivateRepository({ repository, plan: planFor() });

    await expect(outcome).rejects.toBeInstanceOf(LwqlPrivateCollectionAbsentError);
    await expect(outcome).rejects.toHaveProperty("cause", readError);
    expect(runStatementsCalls).toHaveLength(0);
  });

  /** @scenario "The read goes through every replica of the widest cluster, under its discovered name" */
  it("reads through every replica when the cluster has more than one host", async () => {
    const probe = vi.fn<Probe>(async () => undefined);
    const plan = planFor();

    await convergeLwqlPrivateRepository({
      repository: hiddenListServer({
        probe,
        hostCount: "2",
        clusterName: "replicas_main",
      }).repository,
      plan,
    });

    expect(plan.names.database).not.toBe("replicas_main");
    expect(probe).toHaveBeenCalledWith(expect.objectContaining({ cluster: "replicas_main" }));
  });

  /** @scenario "A single-host private ClickHouse is read on that host" */
  it("reads on the one host when the cluster has a single host", async () => {
    const probe = vi.fn<Probe>(async () => undefined);

    await convergeLwqlPrivateRepository({
      repository: hiddenListServer({ probe, hostCount: "1" }).repository,
      plan: planFor(),
    });

    expect(probe).toHaveBeenCalledWith(expect.objectContaining({ cluster: undefined }));
  });

  /** @scenario "A private ClickHouse reporting more replicas than its widest cluster reaches is refused before any read" */
  it("refuses before any read when system.replicas reports more hosts than any cluster holds", async () => {
    const probe = vi.fn<Probe>(async () => undefined);
    const { repository, runStatementsCalls } = hiddenListServer({
      probe,
      hostCount: "1",
      replicaCount: "2",
    });

    const outcome = convergeLwqlPrivateRepository({ repository, plan: planFor() });

    await expect(outcome).rejects.toBeInstanceOf(LwqlPrivateReplicasUnreachableError);
    await expect(outcome).rejects.toMatchObject({ replicaCount: 2, reached: 1 });
    expect(probe).not.toHaveBeenCalled();
    expect(runStatementsCalls).toHaveLength(0);
  });

  /** @scenario "A private ClickHouse reporting more replicas than its widest cluster reaches is refused before any read" */
  it("refuses before any read when the widest cluster holds fewer hosts than system.replicas reports", async () => {
    const probe = vi.fn<Probe>(async () => undefined);
    const { repository, runStatementsCalls } = hiddenListServer({
      probe,
      hostCount: "2",
      replicaCount: "3",
    });

    const outcome = convergeLwqlPrivateRepository({ repository, plan: planFor() });

    await expect(outcome).rejects.toBeInstanceOf(LwqlPrivateReplicasUnreachableError);
    await expect(outcome).rejects.toMatchObject({ replicaCount: 3, reached: 2 });
    expect(probe).not.toHaveBeenCalled();
    expect(runStatementsCalls).toHaveLength(0);
  });
});

function planFor(): LwqlConvergencePlan {
  const request = LangWatchQLSelfProvisioningService.create().request({
    source: {
      ...SOURCE,
      CLICKHOUSE_URL: "http://admin:secret@clickhouse:8123/langwatch",
    },
  });
  if (!request.requested || !request.complete) throw new Error("the source is complete");
  return {
    request,
    names: {
      database: "langwatch",
      restrictedUser: "langwatch_lwql",
      settingsProfile: "lwql_restricted",
      keyMapTable: "lwql_api_key_tenant_map",
      tenantSetting: "custom_api_key_hash",
    },
    sourceDatabase: () => "langwatch",
    schema: "public",
    settings: {},
    openRepository: () => {
      throw new Error("no ClickHouse in this test");
    },
  };
}

describe("given the scoped converge of either kind", () => {
  /** @scenario "The project-keys copy is written and granted on every scoped converge" */
  it("writes the project-keys copy on a full converge", async () => {
    const { ran, database } = recordingDatabase();

    await convergeLwqlAccessModel({ database, plan: planFor() });

    expect(projectKeysStatements(ran).some((s) => s.includes("CREATE OR REPLACE VIEW"))).toBe(true);
    expect(projectKeysStatements(ran).some((s) => s.includes("GRANT SELECT"))).toBe(true);
  });

  /** @scenario "The project-keys copy is written and granted on every scoped converge" */
  it("writes it on a drift repair only when it is a gap, after the group's grants", async () => {
    const { ran, database } = recordingDatabase();
    const [view = ""] = LangWatchQLSelfProvisioningService.create().approvedPostgresViews();

    await convergeLwqlAccessModel({
      database,
      plan: planFor(),
      only: {
        clickHouse: [],
        postgres: [{ kind: "scoped", view, repair: "absent" }],
        isKeyMapMissing: false,
      },
    });

    expect(projectKeysStatements(ran)).toEqual([]);

    const gapped = recordingDatabase();
    await convergeLwqlAccessModel({
      database: gapped.database,
      plan: planFor(),
      only: {
        clickHouse: [],
        postgres: [{ kind: "scoped", view: LWQL_PROJECT_KEYS_VIEW, repair: "absent" }],
        isKeyMapMissing: false,
      },
    });
    const created = gapped.ran.findIndex((s) => s.includes(`"${LWQL_PROJECT_KEYS_VIEW}"`));
    const granted = gapped.ran.findIndex((s) => s.includes('GRANT USAGE ON SCHEMA "lwql_scoped"'));
    expect(created).toBeGreaterThan(granted);
  });
});
