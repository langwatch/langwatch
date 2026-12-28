import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ClickHouseSchemaLock, ServerKindUnreadableError } from "@langwatch/clickhouse-client";
import type * as Observability from "@langwatch/observability";
import { beforeEach, describe, expect, it, vi } from "vitest";

const stubs = vi.hoisted(() => ({
  reconcileTTL: vi.fn(
    async (_options: { connectionUrl?: string; managedTables?: readonly string[] }) => undefined,
  ),
  runMigrations: vi.fn(
    async (_options: { connectionUrl?: string; managed?: boolean }) => undefined,
  ),
  waitForClickHouse: vi.fn(async () => undefined),
  provisionManagedAppUser: vi.fn(async (_urls: { adminUrl: string; appUrl: string }) => ({
    statements: 0,
  })),
  warn: vi.fn((_fields: { envVar?: string }, _message: string) => undefined),
}));

vi.mock("@langwatch/observability", async (importOriginal) => {
  const original = await importOriginal<typeof Observability>();
  return {
    ...original,
    createLogger: (name: string) =>
      Object.assign(Object.create(original.createLogger(name)), { warn: stubs.warn }),
  };
});

vi.mock("../goose.migration-runner.ts", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runMigrations: stubs.runMigrations,
  waitForClickHouse: stubs.waitForClickHouse,
}));
vi.mock("../ttl.reconciler.ts", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  reconcileTTL: stubs.reconcileTTL,
}));

vi.mock("../managed-server.app-user.ts", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  provisionManagedAppUser: stubs.provisionManagedAppUser,
  assertManagedServersAdministered: async () => undefined,
}));

import {
  ClickHouseMigrateTask,
  migrateClickHouseEndpoint,
  resolveClickHouseMigrationTaskConfig,
  resolveStagedClickHouseEndpoints,
} from "../clickhouse-migrate.task.ts";
import { databaseEngineClauseOf, databaseEngineRefusalOf } from "../goose.migration-runner.ts";

/** A lock of the test's own, so a migration elsewhere on the machine never holds it up. */
function privateLock(): ClickHouseSchemaLock {
  return ClickHouseSchemaLock.create({
    lockPath: join(mkdtempSync(join(tmpdir(), "migrate-task-lock-")), "schema.lock"),
  });
}

describe("clickhouse-migrate task", () => {
  beforeEach(() => {
    stubs.runMigrations.mockClear();
    stubs.reconcileTTL.mockClear();
    stubs.waitForClickHouse.mockClear();
    stubs.provisionManagedAppUser.mockClear();
  });

  it("waits for the shared endpoint before it queues on the schema lock", async () => {
    await ClickHouseMigrateTask.create({
      lock: privateLock(),
      source: { CLICKHOUSE_URL: "http://shared:8123", CLICKHOUSE_MIGRATE_WAIT_SECONDS: "30" },
    }).execute();

    expect(stubs.waitForClickHouse).toHaveBeenCalledExactlyOnceWith({
      connectionUrl: "http://shared:8123",
      waitSeconds: 30,
    });
    expect(stubs.waitForClickHouse.mock.invocationCallOrder[0]).toBeLessThan(
      stubs.runMigrations.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("runs schema work once for each physical private endpoint", async () => {
    await ClickHouseMigrateTask.createFromConfig({
      lock: privateLock(),
      config: {
        buildTime: false,
        sharedUrl: "http://shared:8123",
        privateEndpoints: [
          { organizationId: "org-2", url: "http://shared:8123" },
          { organizationId: "org-1", url: "http://private:8123" },
          { organizationId: "org-4", url: "http://private:8123" },
          { organizationId: "org-3", url: "http://other-private:8123" },
        ],
      },
    }).execute();

    expect(stubs.runMigrations).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ connectionUrl: "http://shared:8123", verbose: true }),
    );
    expect(stubs.reconcileTTL).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ connectionUrl: "http://shared:8123", verbose: true }),
    );
    expect(stubs.runMigrations).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ connectionUrl: "http://private:8123", verbose: true }),
    );
    expect(stubs.reconcileTTL).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ connectionUrl: "http://private:8123", verbose: true }),
    );
    expect(stubs.runMigrations).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ connectionUrl: "http://other-private:8123", verbose: true }),
    );
    expect(stubs.reconcileTTL).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ connectionUrl: "http://other-private:8123", verbose: true }),
    );
    expect(stubs.runMigrations).toHaveBeenCalledTimes(3);
    expect(stubs.reconcileTTL).toHaveBeenCalledTimes(3);
  });

  it("does nothing during BUILD_TIME even when endpoints are configured", async () => {
    await ClickHouseMigrateTask.createFromConfig({
      lock: privateLock(),
      config: {
        buildTime: true,
        sharedUrl: "http://shared:8123",
        privateEndpoints: [{ organizationId: "org-1", url: "http://private:8123" }],
      },
    }).execute();

    expect(stubs.runMigrations).not.toHaveBeenCalled();
    expect(stubs.reconcileTTL).not.toHaveBeenCalled();
  });

  it("parses task-owned endpoint input without a composed application runtime", () => {
    expect(
      resolveClickHouseMigrationTaskConfig({
        CLICKHOUSE_URL: "http://shared:8123",
        CLICKHOUSE_URL__primary__org_1: "http://private:8123",
      }),
    ).toEqual({
      buildTime: false,
      sharedUrl: "http://shared:8123",
      privateEndpoints: [{ organizationId: "org_1", url: "http://private:8123" }],
      settings: {
        coldStorageEnabled: false,
        hotDayOverrides: {},
        childEnvironment: {},
        waitSeconds: 180,
      },
    });
  });

  it("migrates every endpoint with the cluster, cold-storage and hot-days settings the input named", async () => {
    await ClickHouseMigrateTask.create({
      lock: privateLock(),
      source: {
        CLICKHOUSE_URL: "http://shared:8123",
        CLICKHOUSE_CLUSTER: "main",
        CLICKHOUSE_COLD_STORAGE_ENABLED: "true",
        CLICKHOUSE_COLD_STORAGE_SPANS_TTL_DAYS: "30",
        PATH: "/usr/bin",
        UNRELATED_SECRET: "never-forwarded",
      },
    }).execute();

    expect(stubs.runMigrations).toHaveBeenCalledExactlyOnceWith({
      connectionUrl: "http://shared:8123",
      clusterName: "main",
      childEnvironment: { PATH: "/usr/bin" },
      waitSeconds: 180,
      verbose: true,
    });
    expect(stubs.reconcileTTL).toHaveBeenCalledExactlyOnceWith({
      connectionUrl: "http://shared:8123",
      clusterName: "main",
      coldStorageEnabled: true,
      hotDayOverrides: { CLICKHOUSE_COLD_STORAGE_SPANS_TTL_DAYS: "30" },
      managedTables: [],
      verbose: true,
    });
  });

  describe("when the task is created with a managed table list", () => {
    /** @scenario "The migrate task passes the list it was created with to every endpoint" */
    it("hands that list to the reconciler for the shared and a private endpoint", async () => {
      await ClickHouseMigrateTask.create({
        lock: privateLock(),
        source: {
          CLICKHOUSE_URL: "http://shared:8123",
          CLICKHOUSE_URL__primary__org_1: "http://private:8123",
        },
        managedTables: ["stored_spans", "trace_summaries"],
      }).execute();

      expect(stubs.reconcileTTL).toHaveBeenCalledTimes(2);
      for (const [options] of stubs.reconcileTTL.mock.calls) {
        expect(options.managedTables).toEqual(["stored_spans", "trace_summaries"]);
      }
    });
  });

  describe("when a managed server has an administrator", () => {
    const source = {
      CLICKHOUSE_URL: "http://shared:8123/langwatch",
      CLICKHOUSE_URL__acme__org_1: "https://app:pw@managed:443/langwatch",
      CLICKHOUSE_ADMIN_URL__acme__org_1: "https://admin:pw@managed:443/langwatch",
      CLICKHOUSE_SERVER_KIND__acme__org_1: "managed",
      CLICKHOUSE_URL__beta__org_2: "http://default:pw@private:8123/langwatch",
    };

    /** @scenario "Tasks sign in to a managed server as its administrator" */
    it("migrates as the administrator, then makes the app's user on that server alone", async () => {
      await ClickHouseMigrateTask.create({ lock: privateLock(), source }).execute();

      expect(stubs.runMigrations.mock.calls.map(([options]) => options.connectionUrl)).toEqual([
        source.CLICKHOUSE_URL,
        source.CLICKHOUSE_ADMIN_URL__acme__org_1,
        source.CLICKHOUSE_URL__beta__org_2,
      ]);
      expect(stubs.runMigrations.mock.calls.map(([options]) => options.managed)).toEqual([
        undefined,
        true,
        undefined,
      ]);
      expect(stubs.provisionManagedAppUser).toHaveBeenCalledExactlyOnceWith({
        adminUrl: source.CLICKHOUSE_ADMIN_URL__acme__org_1,
        appUrl: source.CLICKHOUSE_URL__acme__org_1,
      });
      expect(stubs.provisionManagedAppUser.mock.invocationCallOrder[0]).toBeGreaterThan(
        stubs.reconcileTTL.mock.invocationCallOrder[1] ?? Number.POSITIVE_INFINITY,
      );
    });

    /** @scenario "Tasks sign in to a managed server as its administrator" */
    it("makes the app's user for the copy too, only where it is given the app's URL", async () => {
      const [url, appUrl] = [
        source.CLICKHOUSE_ADMIN_URL__acme__org_1,
        source.CLICKHOUSE_URL__acme__org_1,
      ];
      const endpoint = { url, source: {}, serverKind: "managed" as const };

      await migrateClickHouseEndpoint({ ...endpoint, lock: privateLock() });
      expect(stubs.provisionManagedAppUser).not.toHaveBeenCalled();

      await migrateClickHouseEndpoint({ ...endpoint, appUrl, lock: privateLock() });
      expect(stubs.provisionManagedAppUser.mock.calls).toEqual([[{ adminUrl: url, appUrl }]]);
    });

    /** @scenario "Without an administrator every task signs in with the route" */
    it("uses each route as it is and makes no user where none is set", async () => {
      const { CLICKHOUSE_ADMIN_URL__acme__org_1: _admin, ...routes } = source;
      await ClickHouseMigrateTask.create({ lock: privateLock(), source: routes }).execute();

      expect(stubs.runMigrations.mock.calls.map(([options]) => options.connectionUrl)).toEqual([
        source.CLICKHOUSE_URL,
        source.CLICKHOUSE_URL__acme__org_1,
        source.CLICKHOUSE_URL__beta__org_2,
      ]);
      expect(stubs.provisionManagedAppUser).not.toHaveBeenCalled();
    });

    /** @scenario "The upgrade stops when a managed server's administrator is not set" */
    it.each(["acme__org_1", "org_1"])(
      "names the administrator's variable of the route %s",
      (name) => {
        const { privateEndpoints } = resolveClickHouseMigrationTaskConfig({
          [`CLICKHOUSE_URL__${name}`]: "https://app:pw@managed/langwatch",
          CLICKHOUSE_SERVER_KIND__acme__org_1: "managed",
        });

        expect(privateEndpoints.map(({ adminVariable }) => adminVariable)).toEqual([
          `CLICKHOUSE_ADMIN_URL__${name}`,
        ]);
      },
    );
  });

  describe("when two variables name one organization", () => {
    it("refuses rather than migrating whichever it read last", () => {
      expect(() =>
        resolveClickHouseMigrationTaskConfig({
          CLICKHOUSE_URL__primary__org_1: "http://one:8123",
          CLICKHOUSE_URL__standby__org_1: "http://two:8123",
        }),
      ).toThrow(/org_1/);
    });
  });

  describe("when the whole environment is the input", () => {
    it("migrates the shared endpoint the environment named", async () => {
      await ClickHouseMigrateTask.create({
        lock: privateLock(),
        source: { CLICKHOUSE_URL: "http://shared:8123" },
      }).execute();

      expect(stubs.runMigrations).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ connectionUrl: "http://shared:8123", verbose: true }),
      );
      expect(stubs.reconcileTTL).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ connectionUrl: "http://shared:8123", verbose: true }),
      );
    });

    it("runs nothing when no endpoint is configured at all", async () => {
      await ClickHouseMigrateTask.create({
        lock: privateLock(),
        source: {},
      }).execute();

      expect(stubs.runMigrations).not.toHaveBeenCalled();
      expect(stubs.reconcileTTL).not.toHaveBeenCalled();
    });
  });

  describe("when an organization's own server is declared managed", () => {
    const source = {
      CLICKHOUSE_URL: "http://shared:8123/langwatch",
      CLICKHOUSE_CLUSTER: "shared_cluster",
      CLICKHOUSE_COLD_STORAGE_ENABLED: "true",
      CLICKHOUSE_URL__acme__org_1: "https://u:p@managed:8443/langwatch",
      CLICKHOUSE_URL__beta__org_2: "http://own:8123/langwatch",
      CLICKHOUSE_SERVER_KIND__acme__org_1: "managed",
    };
    const optionsFor = (host: string) =>
      stubs.runMigrations.mock.calls.find(([options]) =>
        options.connectionUrl?.includes(host),
      )?.[0];
    const ttlFor = (host: string) =>
      stubs.reconcileTTL.mock.calls.find(([options]) => options.connectionUrl?.includes(host))?.[0];

    /** @scenario "Each server is migrated with its own cluster and database engine" */
    it("keeps the shared cluster and cold storage off that server alone", async () => {
      await ClickHouseMigrateTask.create({ lock: privateLock(), source }).execute();

      for (const host of ["shared:8123", "own:8123"]) {
        expect(optionsFor(host)).toMatchObject({ clusterName: "shared_cluster" });
        expect(optionsFor(host)?.managed).toBeUndefined();
        expect(ttlFor(host)).toMatchObject({
          clusterName: "shared_cluster",
          coldStorageEnabled: true,
          managed: undefined,
        });
      }
      expect(optionsFor("managed:8443")).toMatchObject({ clusterName: "default", managed: true });
      expect(ttlFor("managed:8443")).toMatchObject({
        clusterName: "default",
        coldStorageEnabled: false,
        managed: true,
      });
    });

    /** @scenario "Each server is migrated with its own cluster and database engine" */
    it("names a database engine only for a self-run cluster", () => {
      const config = { database: "langwatch", clusterName: "shared_cluster", managed: false };

      expect(databaseEngineClauseOf({ config })).toBe(
        "ENGINE = Replicated('/clickhouse/databases/langwatch', '{shard}', '{replica}')",
      );
      expect(databaseEngineClauseOf({ config: { ...config, clusterName: undefined } })).toBe("");
      expect(
        databaseEngineClauseOf({ config: { ...config, clusterName: "default", managed: true } }),
      ).toBe("");
    });

    /** @scenario "Each server is migrated with its own cluster and database engine" */
    it("blames the service, not CLICKHOUSE_CLUSTER, for a managed database that is not Replicated", () => {
      const config = { database: "langwatch", clusterName: "default" };
      const refusalOf = (managed: boolean, engine: string) =>
        databaseEngineRefusalOf({ config: { ...config, managed }, engine });

      expect(refusalOf(true, "Atomic")).toMatch(/managed ClickHouse gave database "langwatch"/);
      expect(refusalOf(true, "Atomic")).not.toContain("CLICKHOUSE_CLUSTER");
      expect(refusalOf(false, "Atomic")).toContain("CLICKHOUSE_CLUSTER is set");
      expect(refusalOf(true, "Replicated")).toBeUndefined();
    });

    /** @scenario "A kind for an organization with no route is reported" */
    it("warns of a kind whose organization no live, staged or retired route names", () => {
      stubs.warn.mockClear();
      resolveClickHouseMigrationTaskConfig({
        ...source,
        CLICKHOUSE_STAGED_URL__c__org_3: "https://u:p@staged:8443/langwatch",
        CLICKHOUSE_RETIRED_URL__d__org_4: "https://u:p@retired:8443/langwatch",
        CLICKHOUSE_SERVER_KIND__c__org_3: "managed",
        CLICKHOUSE_SERVER_KIND__d__org_4: "managed",
        CLICKHOUSE_SERVER_KIND__acme__org_typo: "managed",
      });

      expect(stubs.warn.mock.calls.map(([fields]) => fields.envVar)).toEqual([
        "CLICKHOUSE_SERVER_KIND__acme__org_typo",
      ]);
    });

    /** @scenario "Migrations stop when a server's kind cannot be read" */
    it("fails before any server when the kind is not one it knows", () => {
      const unreadable = { ...source, CLICKHOUSE_SERVER_KIND__acme__org_1: "Managed" };

      expect(() => resolveClickHouseMigrationTaskConfig(unreadable)).toThrow(
        ServerKindUnreadableError,
      );
    });
  });

  describe("when an organization names a staged server", () => {
    const source = {
      CLICKHOUSE_URL: "http://shared:8123/langwatch",
      CLICKHOUSE_STAGED_URL__acme__org_1: "https://u:p@managed:8443/langwatch",
    };

    /** @scenario "Migrations reach a staged server" */
    it("lists it as staged, apart from the private endpoints routing reads", () => {
      const config = resolveClickHouseMigrationTaskConfig(source);

      expect(config.privateEndpoints).toEqual([]);
      expect(resolveStagedClickHouseEndpoints(source)).toEqual([
        { organizationId: "org_1", url: "https://u:p@managed:8443/langwatch" },
      ]);
    });

    /** @scenario "The upgrade stops when a managed server's administrator is not set" */
    it("names the administrator's variable of a staged managed server", () => {
      const kind = { CLICKHOUSE_SERVER_KIND__acme__org_1: "managed" };

      expect(resolveStagedClickHouseEndpoints({ ...source, ...kind })).toMatchObject([
        { adminVariable: "CLICKHOUSE_ADMIN_URL__acme__org_1" },
      ]);
    });

    /** @scenario "A broken staged route never blocks live maintenance" */
    it("resolves the live config even when two staged variables name one organization", () => {
      const config = resolveClickHouseMigrationTaskConfig({
        ...source,
        CLICKHOUSE_STAGED_URL__beta__org_1: "https://managed-2:8443/langwatch",
      });

      expect(config.sharedUrl).toBe("http://shared:8123/langwatch");
      expect(config.privateEndpoints).toEqual([]);
    });

    /** @scenario "Migrations reach a staged server" */
    it("leaves it to the copy task, migrating only the live endpoints", async () => {
      await ClickHouseMigrateTask.create({ lock: privateLock(), source }).execute();

      expect(stubs.runMigrations).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ connectionUrl: "http://shared:8123/langwatch" }),
      );
    });

    /** @scenario "A broken staged route never blocks live maintenance" */
    it("runs the live migrations even when two staged variables name one organization", async () => {
      await ClickHouseMigrateTask.create({
        lock: privateLock(),
        source: {
          ...source,
          CLICKHOUSE_STAGED_URL__beta__org_1: "https://managed-2:8443/langwatch",
        },
      }).execute();

      expect(stubs.runMigrations).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ connectionUrl: "http://shared:8123/langwatch" }),
      );
    });
  });
});
