import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { AuditLogApi } from "@langwatch/audit-log-contract";
import { AuthzApi } from "@langwatch/authz-contract";
import {
  DataRetentionApi,
  MIGRATION_DEFAULT_RETENTION_DAYS,
  PLATFORM_DEFAULT_RETENTION_DAYS,
} from "@langwatch/data-retention-contract";
import { BillingApi } from "@langwatch/enterprise-billing-contract";
import { EntitlementApi } from "@langwatch/entitlement-contract";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { bootInstalledProcess } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import { testPeer } from "@langwatch/process/testing";
import { isDeclaredMigrationStep } from "@langwatch/upgrade/step";
import { UserApi } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { dataRetentionProcessModule } from "../../data-retention.module.ts";
import {
  createDataRetentionTestAuditLog,
  createDataRetentionTestAuthz,
  createDataRetentionTestBilling,
  createDataRetentionTestEntitlement,
  createDataRetentionTestFlags,
  createDataRetentionTestUsers,
  retentionTestGraph,
} from "./data-retention.fixture.ts";

function process(
  role: "api" | "worker",
  config: { platformDefaultDays?: string; nodeEnvironment?: string } = {},
) {
  return bootInstalledProcess({
    role,
    modules: [dataRetentionProcessModule],
    config: {
      "data-retention": {
        platformDefaultDays: config.platformDefaultDays,
        isSaas: true,
        nodeEnvironment: config.nodeEnvironment,
      },
    },
    stores: memoryStores(),
    peers: [
      testPeer({ token: AuthzApi, instance: createDataRetentionTestAuthz() }),
      testPeer({ token: UserApi, instance: createDataRetentionTestUsers() }),
      testPeer({ token: EntitlementApi, instance: createDataRetentionTestEntitlement() }),
      testPeer({ token: BillingApi, instance: createDataRetentionTestBilling() }),
      testPeer({ token: FeatureFlagApi, instance: createDataRetentionTestFlags() }),
      testPeer({ token: AuditLogApi, instance: createDataRetentionTestAuditLog() }),
    ],
  });
}

describe("data retention app installation", () => {
  it.each(["api", "worker"] as const)("installs a working app in the %s role", async (role) => {
    const runtime = await process(role);

    try {
      const app = runtime.service(DataRetentionApi);

      expect(runtime.module(dataRetentionProcessModule).provided).toBe(app);

      // The memory placement reader starts empty: with no row, the project's data is kept long.
      await expect(
        app.getResolvedForProject({ projectId: retentionTestGraph.projectId }),
      ).resolves.toEqual({
        traces: MIGRATION_DEFAULT_RETENTION_DAYS,
        scenarios: MIGRATION_DEFAULT_RETENTION_DAYS,
        experiments: MIGRATION_DEFAULT_RETENTION_DAYS,
      });
      expect(app.getPlatformDefaultRetentionDays()).toBe(PLATFORM_DEFAULT_RETENTION_DAYS);

      await expect(app.listByProject({ projectId: retentionTestGraph.projectId })).resolves.toEqual(
        [],
      );

      // The settings page's read resolves through the same reader, with nothing to edit.
      await expect(
        app.getPolicySnapshot({ projectId: retentionTestGraph.projectId, userId: "user-1" }),
      ).resolves.toMatchObject({
        canConfigureRetention: false,
        rules: [],
        effective: {
          traces: MIGRATION_DEFAULT_RETENTION_DAYS,
          scenarios: MIGRATION_DEFAULT_RETENTION_DAYS,
          experiments: MIGRATION_DEFAULT_RETENTION_DAYS,
        },
      });
    } finally {
      await runtime.stop();
    }
  });

  describe("when a worker installs data retention", () => {
    /** @scenario "Data retention installs no project-scope fold and no replay step" */
    it("hosts no project-scope pipeline and collects no project-scope replay step", async () => {
      const runtime = await process("worker");

      try {
        const steps = runtime.migrationSteps(isDeclaredMigrationStep).map(({ id }) => id);

        expect(steps).not.toContain("data-retention:replay-project-scope");
        expect(dataRetentionProcessModule.eventing?.pipeline).toContain(
          "data_retention_seat_policy",
        );
        expect(dataRetentionProcessModule.eventing?.pipeline).not.toContain(
          "data_retention_project_scope",
        );
      } finally {
        await runtime.stop();
      }
    });
  });

  describe("when the upgrade steps are listed", () => {
    /** @scenario "The step does not run on self-hosted" */
    it("declares the Growth storage step for Cloud only, after older releases are gone", async () => {
      const runtime = await process("worker");

      try {
        const step = runtime
          .migrationSteps(isDeclaredMigrationStep)
          .find(({ id }) => id === "data-retention:growth-included-storage-for-existing-plans");

        expect(step).toMatchObject({
          kind: "tenant",
          tenants: "organization",
          enrolledAutomatically: true,
          runsAutomaticallyOnSelfHosted: false,
          needsOldWritersGone: true,
        });
        expect(step).not.toHaveProperty("migratedIsSteady");
      } finally {
        await runtime.stop();
      }
    });
  });

  describe("when boot validates a platform default named in its configuration", () => {
    /** @scenario "Boot supplies the platform default" */
    it("resolves a scope with no rule to that default, with the contract reading no environment", async () => {
      const runtime = await process("api", {
        platformDefaultDays: "7",
        nodeEnvironment: "test",
      });

      try {
        await expect(
          runtime.service(DataRetentionApi).previewScopeRemoval({
            organizationId: retentionTestGraph.organizationId ?? "",
            scope: { scopeType: "ORGANIZATION", scopeId: retentionTestGraph.organizationId ?? "" },
            userId: "user-1",
          }),
        ).resolves.toEqual({ traces: 7, scenarios: 7, experiments: 7 });
      } finally {
        await runtime.stop();
      }
    });
  });

  describe("when the contract is imported", () => {
    /** @scenario "Boot supplies the platform default" */
    it("holds no read of the process environment", () => {
      const contractSrc = join(import.meta.dirname, "..", "..", "..", "..", "contract", "src");
      const readers = readdirSync(contractSrc)
        .filter((file) => file.endsWith(".ts"))
        .filter((file) =>
          readFileSync(join(contractSrc, file), "utf8")
            .split("\n")
            .some((line) => !/^\s*(\/\/|\/?\*)/.test(line) && /process\.env\b/.test(line)),
        );

      expect(readers).toEqual([]);
    });
  });
});
