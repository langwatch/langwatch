import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ClickHouseSchemaLock } from "@langwatch/clickhouse-client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const stubs = vi.hoisted(() => ({
  reconcileTTL: vi.fn(async (_options: { managedTables?: readonly string[] }) => undefined),
  runMigrations: vi.fn(async () => undefined),
  waitForClickHouse: vi.fn(async () => undefined),
}));

vi.mock("../goose.migration-runner.ts", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runMigrations: stubs.runMigrations,
  waitForClickHouse: stubs.waitForClickHouse,
}));
vi.mock("../ttl.reconciler.ts", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  reconcileTTL: stubs.reconcileTTL,
}));

import {
  ClickHouseMigrateTask,
  resolveClickHouseMigrationTaskConfig,
  resolveStagedClickHouseEndpoints,
} from "../clickhouse-migrate.task.ts";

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
