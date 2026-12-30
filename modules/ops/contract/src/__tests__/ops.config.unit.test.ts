import { parseProcessConfig } from "@langwatch/config";
import { describe, expect, it } from "vitest";

import { opsBrowserConfig, opsConfig } from "../ops.config.ts";

const read = (environment: Record<string, string | undefined>) =>
  parseProcessConfig({ owners: [{ name: "ops", config: opsConfig }], environment }).ops;

describe("ops server configuration", () => {
  describe("given a deployment says nothing about backup metrics", () => {
    /**
     * @scenario "A feature's defaults are the values a deployment already runs on"
     * @scenario "a deployment that says nothing keeps collecting backup status"
     */
    it("keeps collection on, so live monitoring is not disarmed by omission", () => {
      expect(read({}).collectClickHouseBackupMetrics).toBe(true);
      expect(read({ CLICKHOUSE_BACKUP_METRICS_ENABLED: "" }).collectClickHouseBackupMetrics).toBe(
        true,
      );
    });
  });

  describe("given a deployment turns backup metrics off", () => {
    /** @scenario "A feature reads its configuration through its own schema" */
    it("reads every spelling the deployment already used", () => {
      for (const value of ["false", "0", "no", "off", "OFF", " off "]) {
        expect(
          read({ CLICKHOUSE_BACKUP_METRICS_ENABLED: value }).collectClickHouseBackupMetrics,
        ).toBe(false);
      }
    });
  });

  describe("given a deployment sets a value backup metrics do not recognise", () => {
    /** @scenario "an unrecognised value is treated as enabled" */
    it("keeps collection on rather than disarming monitoring", () => {
      for (const value of ["banana", "2", "enabled"]) {
        expect(
          read({ CLICKHOUSE_BACKUP_METRICS_ENABLED: value }).collectClickHouseBackupMetrics,
        ).toBe(true);
      }
    });
  });

  describe("given usage statistics are opted out of", () => {
    /** @scenario "A feature reads its configuration through its own schema" */
    it("reads the opt-out at the deployment's own spelling", () => {
      expect(read({ DISABLE_USAGE_STATS: "1" }).usageStats.disabled).toBe(true);
      expect(read({}).usageStats.disabled).toBe(false);
    });
  });

  describe("given a deployment sets how many tenants a worker moves at once", () => {
    /** @scenario "The migration pace is a whole number from zero to a hundred, or left out" */
    it("reads the number, zero included, and refuses anything else", () => {
      const pace = (value: string) =>
        read({ SYSTEM_MIGRATIONS_TENANT_CONCURRENCY: value }).systemMigrationsTenantConcurrency;

      expect(read({}).systemMigrationsTenantConcurrency).toBeUndefined();
      expect(pace(" ")).toBeUndefined();
      expect(pace("0")).toBe(0);
      expect(pace("3")).toBe(3);
      for (const refused of ["-1", "1.5", "101", "fast"]) {
        expect(() => pace(refused)).toThrow(/SYSTEM_MIGRATIONS_TENANT_CONCURRENCY/);
      }
    });
  });

  describe("given a deployment does not ask for Cloud admin", () => {
    /** @scenario "Cloud admin is on only when asked for and the licence key matches the release" */
    it("keeps LANGWATCH_CLOUD_OPS off by default", () => {
      expect(read({}).cloudOps).toBe(false);
      expect(read({ LANGWATCH_CLOUD_OPS: "false" }).cloudOps).toBe(false);
    });
  });

  describe("given a deployment asks for Cloud admin", () => {
    /** @scenario "Cloud admin is on only when asked for and the licence key matches the release" */
    it("reads the switch as a boolean and refuses anything else", () => {
      expect(read({ LANGWATCH_CLOUD_OPS: "true" }).cloudOps).toBe(true);
      expect(read({ LANGWATCH_CLOUD_OPS: "1" }).cloudOps).toBe(true);
      expect(() => read({ LANGWATCH_CLOUD_OPS: "maybe" })).toThrow(/LANGWATCH_CLOUD_OPS/);
    });
  });

  describe("given a deployment still sets ADMIN_EMAILS for the one-time operator seed", () => {
    /** @scenario "A still-set ADMIN_EMAILS seeds its verified users once" */
    it("reads the comma-separated addresses, trimmed, blanks dropped", () => {
      expect(read({}).adminEmails).toEqual([]);
      expect(read({ ADMIN_EMAILS: " ana@acme.com, ,bo@acme.com " }).adminEmails).toEqual([
        "ana@acme.com",
        "bo@acme.com",
      ]);
    });
  });

  describe("given CLICKHOUSE_OPS_PASSWORD_FILE", () => {
    it("reads the path when one is set", () => {
      expect(
        read({ CLICKHOUSE_OPS_PASSWORD_FILE: "/var/run/clickhouse-ops/password" })
          .clickhouseOpsPasswordFile,
      ).toBe("/var/run/clickhouse-ops/password");
    });

    /** @scenario "A blank CLICKHOUSE_OPS_PASSWORD_FILE is the same as unset" */
    it("treats a blank value as unset", () => {
      expect(read({ CLICKHOUSE_OPS_PASSWORD_FILE: " " }).clickhouseOpsPasswordFile).toBeUndefined();
    });
  });

  describe("given the browser is told what ops answers", () => {
    /** @scenario "The browser learns Cloud admin from what the ops process answered" */
    it("projects the running answer and never the switch or a key", async () => {
      const config = read({ LANGWATCH_CLOUD_OPS: "true" });

      await expect(
        opsBrowserConfig.project(config, { offersCloudOps: () => false }),
      ).resolves.toEqual({ cloudOps: false });
      await expect(
        opsBrowserConfig.project(config, { offersCloudOps: () => true }),
      ).resolves.toEqual({ cloudOps: true });
    });
  });
});
