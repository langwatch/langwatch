/**
 * @vitest-environment node
 * The installed upgrade step saves settings and starts no rewrite of stored data.
 * @see modules/data-retention/specs/growth-included-storage-existing-plans.feature
 */
import { AuditLogApi } from "@langwatch/audit-log-contract";
import { AuthzApi } from "@langwatch/authz-contract";
import { DataRetentionApi } from "@langwatch/data-retention-contract";
import { BillingApi } from "@langwatch/enterprise-billing-contract";
import { EntitlementApi } from "@langwatch/entitlement-contract";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { bootInstalledProcess } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import { testPeer } from "@langwatch/process/testing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { isDeclaredMigrationStep, isTenantMigrationStep } from "@langwatch/upgrade/step";
import { UserApi } from "@langwatch/user-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import { dataRetentionProcessModule } from "../../data-retention.module.ts";
import { MemoryRetroactiveRetentionRepository } from "../../repositories/memory/memory.retroactive-retention.repository.ts";
import { RetentionExtensionService } from "../../services/retention-extension.service.ts";
import {
  createDataRetentionTestAuthz,
  createDataRetentionTestBilling,
  createDataRetentionTestEntitlement,
  createDataRetentionTestFlags,
  createDataRetentionTestUsers,
} from "./data-retention.fixture.ts";

const organizationId = "organization-growth";
const scope = { scopeType: "ORGANIZATION" as const, scopeId: organizationId };

/** Everything that rewrites or deletes stored rows, and everything that sends a command to. */
function spyOnStoredRows() {
  const store = MemoryRetroactiveRetentionRepository.prototype;
  const commands = RetentionExtensionService.prototype;
  return {
    rewrites: [
      vi.spyOn(store, "triggerUpdate"),
      vi.spyOn(store, "raiseRetention"),
      vi.spyOn(store, "startKeepForeverRewrite"),
      vi.spyOn(store, "raiseIdIndexRetention"),
    ],
    activation: vi.spyOn(commands, "extendFromActivation").mockResolvedValue(undefined),
    others: [
      vi.spyOn(commands, "extendFromSave"),
      vi.spyOn(commands, "recordChange"),
      vi.spyOn(commands, "requestApply"),
      vi.spyOn(commands, "applyToProjects"),
    ],
  };
}

function bootWorker() {
  const entitlement = createDataRetentionTestEntitlement();
  return bootInstalledProcess({
    role: "worker",
    modules: [dataRetentionProcessModule],
    config: {
      "data-retention": {
        platformDefaultDays: undefined,
        isSaas: true,
        nodeEnvironment: "test",
      },
    },
    stores: memoryStores(),
    peers: [
      testPeer({ token: AuthzApi, instance: createDataRetentionTestAuthz() }),
      testPeer({ token: UserApi, instance: createDataRetentionTestUsers() }),
      testPeer({
        token: EntitlementApi,
        instance: createApiFixture<EntitlementApi>({
          getActivePlan: async (input) => ({
            ...(await entitlement.getActivePlan(input)),
            type: "GROWTH_SEAT_USD_ANNUAL",
            planSource: "subscription",
          }),
        }),
      }),
      testPeer({
        token: BillingApi,
        instance: createDataRetentionTestBilling({
          subscriptions: [{ plan: "GROWTH", pausedForPayment: false }],
        }),
      }),
      testPeer({ token: FeatureFlagApi, instance: createDataRetentionTestFlags({ state: "on" }) }),
      testPeer({
        token: AuditLogApi,
        instance: createApiFixture<AuditLogApi>({
          findForOrganization: async () => [
            {
              id: "entry-1",
              createdAt: new Date(1_000),
              userId: "user-1",
              actorUserId: null,
              organizationId,
              projectId: null,
              action: "organization.createAndAssign",
              error: null,
              ipAddress: null,
              userAgent: null,
              targetKind: null,
              targetId: null,
              auditedProjectIds: [],
            },
          ],
        }),
      }),
    ],
  });
}

describe("given an installed worker while rewrites of stored data are held", () => {
  afterEach(() => vi.restoreAllMocks());

  describe("when the step raises an organization's setting", () => {
    /** @scenario "Only the setting is saved while rewrites are held" */
    it("rewrites and deletes no stored row, and sends no command to", async () => {
      const runtime = await bootWorker();
      try {
        const app = runtime.service(DataRetentionApi);
        await app.setForScope({ organizationId, scope, category: "traces", retentionDays: 49 });
        const stored = spyOnStoredRows();
        const step = runtime
          .migrationSteps(isDeclaredMigrationStep)
          .find(({ id }) => id === "data-retention:growth-included-storage-for-existing-plans");
        if (!isTenantMigrationStep(step)) throw new Error("the step is not declared");

        await expect(step.migrateTenant({ tenantId: organizationId })).resolves.toMatchObject({
          status: "finalized",
        });

        const rules = await app.listOrganizationRules({ organizationId });
        expect(rules.map(({ retentionDays }) => retentionDays)).toEqual([91, 91, 91]);
        for (const spy of [...stored.rewrites, stored.activation, ...stored.others]) {
          expect(spy).not.toHaveBeenCalled();
        }
        // The spies do see a plan start, which extends stored rows as well.
        await app.applyGrowthRetention({ organizationId });
        expect(stored.activation).toHaveBeenCalledOnce();
      } finally {
        await runtime.stop();
      }
    });
  });
});
