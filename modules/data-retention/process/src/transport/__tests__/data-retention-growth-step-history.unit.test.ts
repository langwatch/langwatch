/**
 * @vitest-environment node
 * The upgrade step reads the audit rows that the real door records for a set and a removal.
 * @see modules/data-retention/specs/growth-included-storage-existing-plans.feature
 */
import {
  createTrpcRuntime,
  redactAuditArgs,
  TrpcRootDefinition,
  type TrpcRuntimeMembers,
} from "@langwatch/api/trpc";
import { auditLogJsonValueSchema } from "@langwatch/audit-log-contract";
import { retentionCategories, type ScopeAssignment } from "@langwatch/data-retention-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { testAuthorizeDefaults } from "@langwatch/test-harness/trpc-members";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createDataRetentionTestApp,
  createDataRetentionTestBilling,
  createDataRetentionTestEntitlement,
  createDataRetentionTestProjectScopes,
  MemoryRetentionDirectory,
  retentionTestGraph,
} from "../../app/__tests__/data-retention.fixture.ts";
import { MemoryDataRetentionRepositories } from "../../repositories/memory/memory.data-retention.repositories.ts";
import { type AuditEntry, auditLogOf } from "../../services/__tests__/audit-log.fixture.ts";
import { GrowthIncludedRetentionService } from "../../services/growth-included-retention.service.ts";
import { RetentionChangeHistoryService } from "../../services/retention-change-history.service.ts";
import { dataRetentionTrpcTransport } from "../data-retention.trpc.ts";

type DoorContext = { actor: { id: string } };

const organizationId = retentionTestGraph.organizationId ?? "";
const firstProject = retentionTestGraph.projectId;
const secondProject = "project-2";
const ORGANIZATION: ScopeAssignment = { scopeType: "ORGANIZATION", scopeId: organizationId };
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const PLAN_START = Date.UTC(2026, 10, 20, 9);
const REMOVED_AT = PLAN_START - 35 * DAY;
const PROJECTS_AT = REMOVED_AT - 2 * MINUTE;
const STAFF_AT = PROJECTS_AT - 12 * DAY;
const root = TrpcRootDefinition.forContext<DoorContext>().create({});

/** The settings door over one set of repositories, keeping each audit row as the host writes it. */
function settingsDoor() {
  const entries: AuditEntry[] = [
    { action: "organization.createAndAssign", at: STAFF_AT - 30 * DAY, projectId: null },
  ];
  const members: TrpcRuntimeMembers<DoorContext> = {
    identity: { caller: (ctx) => ({ actor: { type: "user", id: ctx.actor.id } }) },
    authorization: {
      forRequest: () => ({
        ...testAuthorizeDefaults,
        getDecision: async () => ({ permitted: true, organizationRole: null }),
        getProjectAnyDecision: async () => ({ permitted: true, organizationRole: null }),
        checkScopeLineage: async () => ({ kind: "consistent" }),
      }),
    },
    denials: {
      membershipDisabled: () => new Error("membership disabled"),
      liteMemberRestricted: () => new Error("lite member"),
    },
    audit: {
      record: async ({ action, projectId, args }) => {
        entries.push({
          action,
          at: Date.now(),
          projectId: projectId ?? null,
          args: auditLogJsonValueSchema.parse(args),
        });
      },
      redact: ({ procedure, args }) => redactAuditArgs({ input: args, action: procedure }),
      exempt: () => false,
    },
    errors: {
      report: () => {},
      asError: (failure) => (failure instanceof Error ? failure : new Error(String(failure))),
      translate: () => undefined,
    },
  };
  const repositories = {
    ...MemoryDataRetentionRepositories.create(),
    directory: MemoryRetentionDirectory.create(),
    projectScopes: createDataRetentionTestProjectScopes(retentionTestGraph, [secondProject]),
  };
  const app = createDataRetentionTestApp({ repositories });
  const runtime = createTrpcRuntime({ root, procedure: root.procedure, members });
  const caller = root
    .router({ dataRetention: runtime.mount(dataRetentionTrpcTransport, () => app) })
    .createCaller({ actor: { id: "user-1" } });
  return { call: caller.dataRetention, entries, repositories };
}

/** Staff set 91 days, a member set two projects and removed the three, then the plan started. */
async function organizationWithHistory() {
  const { call, entries, repositories } = settingsDoor();
  const target = { projectId: firstProject, organizationId, scope: ORGANIZATION };

  vi.setSystemTime(STAFF_AT);
  for (const category of retentionCategories) {
    await call.setForScope({ ...target, category, retentionDays: 91 });
  }
  vi.setSystemTime(PROJECTS_AT);
  for (const [scopeId, retentionDays] of [
    [firstProject, 182],
    [secondProject, 371],
  ] as const) {
    const scope = { scopeType: "PROJECT" as const, scopeId };
    await call.setForScope({ ...target, scope, category: "traces", retentionDays });
  }
  vi.setSystemTime(REMOVED_AT);
  for (const category of retentionCategories) await call.removeForScope({ ...target, category });
  vi.setSystemTime(PLAN_START);
  for (const category of retentionCategories) {
    await repositories.policies.createIfAbsentForScope({
      organizationId,
      scope: ORGANIZATION,
      category,
      retentionDays: 49,
    });
  }
  vi.setSystemTime(PLAN_START + 20 * DAY);
  return { entries, repositories };
}

describe("given 91 days were saved and removed before the plan stored 49", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"] }));
  afterEach(() => void vi.useRealTimers());

  describe("when the step visits the organization", () => {
    /** @scenario "A time removed before the plan started is still their choice" */
    it.each([
      { log: "every entry", kept: () => true },
      {
        log: "only the removals",
        kept: ({ action }: AuditEntry) => action === "dataRetention.removeForScope",
      },
    ])("leaves it alone with $log in the log", async ({ kept }) => {
      const { entries, repositories } = await organizationWithHistory();
      expect(entries.map(({ action, at }) => [action, at])).toEqual([
        ["organization.createAndAssign", STAFF_AT - 30 * DAY],
        ...Array(3).fill(["dataRetention.setForScope", STAFF_AT]),
        ...Array(2).fill(["dataRetention.setForScope", PROJECTS_AT]),
        ...Array(3).fill(["dataRetention.removeForScope", REMOVED_AT]),
      ]);
      const before = await repositories.policies.findAllInOrganization({ organizationId });
      const plan = await createDataRetentionTestEntitlement().getActivePlan({ organizationId });
      const { logger, lines } = createTestLogger();
      const step = GrowthIncludedRetentionService.create({
        billing: createDataRetentionTestBilling({
          subscriptions: [{ plan: "GROWTH_SEAT_EUR_MONTHLY", pausedForPayment: false }],
        }),
        entitlement: createApiFixture<EntitlementApi>({
          getActivePlan: async () => ({
            ...plan,
            type: "GROWTH_SEAT_EUR_MONTHLY",
            planSource: "subscription",
          }),
        }),
        history: RetentionChangeHistoryService.create({
          auditLog: auditLogOf(entries.filter(kept)),
        }),
        hold: { isSwitchedOn: async () => true },
        repositories,
        logger,
      });

      await expect(step.migrateTenant({ tenantId: organizationId })).resolves.toMatchObject({
        status: "finalized",
        report: { skipped: "organization_changed_storage" },
      });

      const after = await repositories.policies.findAllInOrganization({ organizationId });
      expect(after).toEqual(before);
      expect(
        after
          .toSorted((left, right) => left.retentionDays - right.retentionDays)
          .map(({ scopeId, retentionDays }) => [scopeId, retentionDays]),
      ).toEqual([
        ...Array(3).fill([organizationId, 49]),
        [firstProject, 182],
        [secondProject, 371],
      ]);
      expect([...lines]).toEqual([
        expect.objectContaining({ organizationId, reason: "organization_changed_storage" }),
      ]);
    });
  });
});
