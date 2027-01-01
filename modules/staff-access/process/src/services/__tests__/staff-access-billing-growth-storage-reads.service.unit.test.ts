/** @see modules/staff-access/specs/staff-access-functions-billing.feature */
import {
  type DataRetentionApi,
  retentionCategories,
  type RetentionPolicy,
} from "@langwatch/data-retention-contract";
import type { ActiveSubscriptionFact, BillingApi } from "@langwatch/enterprise-billing-contract";
import type { EntitlementApi, Plan } from "@langwatch/entitlement-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { StaffAccessBillingGrowthStorageReadsService } from "../staff-access-billing-growth-storage-reads.service.ts";

const AT = Date.parse("2026-12-01T00:00:00Z");

type Rule = Pick<RetentionPolicy, "scopeType" | "category" | "retentionDays">;

const everyCategory = (retentionDays: number): Rule[] =>
  retentionCategories.map((category) => ({ scopeType: "ORGANIZATION", category, retentionDays }));

/** Each organization's rules, in the order the organizations started. */
const fleet: Record<string, Rule[]> = {
  org_norule: [],
  org_rule49: everyCategory(49),
  org_partly: [
    { scopeType: "ORGANIZATION", category: "traces", retentionDays: 63 },
    { scopeType: "ORGANIZATION", category: "experiments", retentionDays: 91 },
    { scopeType: "PROJECT", category: "scenarios", retentionDays: 91 },
  ],
  org_all091: everyCategory(91),
  org_forevr: everyCategory(0),
  org_narrow: [...everyCategory(91), { scopeType: "TEAM", category: "traces", retentionDays: 49 }],
  org_others: [],
  org_unpaid: [],
  org_closed: [],
  org_licens: [],
};

const active = (plan: ActiveSubscriptionFact["plan"], pausedForPayment = false) => ({
  plan,
  pausedForPayment,
});
/** One seat subscription unless listed here. */
const subscriptions: Record<string, ActiveSubscriptionFact[]> = {
  org_rule49: [active("FREE"), active("GROWTH")],
  org_others: [active("GROWTH"), active("ENTERPRISE")],
  org_unpaid: [active("GROWTH_SEAT_USD_MONTHLY", true)],
  org_closed: [],
};

const service = StaffAccessBillingGrowthStorageReadsService.create({
  billing: createApiFixture<BillingApi>({
    findActiveSubscriptions: async ({ organizationId }) =>
      subscriptions[organizationId] ?? [active("GROWTH_SEAT_EUR_MONTHLY")],
    findActiveGrowthPlans: async () =>
      Object.keys(fleet).map((organizationId, index) => ({
        organizationId,
        startedAt: AT + index,
        createdAt: AT,
      })),
  }),
  entitlements: createApiFixture<EntitlementApi>({
    getActivePlan: async ({ organizationId }) =>
      ({ planSource: organizationId === "org_licens" ? "license" : "subscription" }) as Plan,
  }),
  dataRetention: createApiFixture<DataRetentionApi>({
    getPlatformDefaultRetentionDays: () => 49,
    listOrganizationRules: async ({ organizationId }) =>
      (fleet[organizationId] ?? []).map((rule, index) => ({
        ...rule,
        id: `${organizationId}_${index}`,
        organizationId,
        scopeId: `scope_${index}`,
        createdAt: new Date(AT),
        updatedAt: new Date(AT),
      })),
  }),
});

const endingsOf = (page: Awaited<ReturnType<typeof service.growthStorage>>) =>
  page.items.map((row) => row.organizationIdEnding);

describe("given Growth organizations on the default, the included and their own days", () => {
  describe("when the function is read", () => {
    /**
     * @scenario "billing.growth_storage reads the organization's own rules only"
     * @scenario "billing.growth_storage leaves out organizations Growth storage is not for"
     */
    it("lists those with a category at the default days, by rule or without one", async () => {
      const page = await service.growthStorage({ input: {} });

      expect(endingsOf(page)).toEqual(["norule", "rule49", "partly"]);
      expect(page.items[2]?.storedDays).toEqual({
        traces: { days: 63, from: "rule" },
        scenarios: { days: 49, from: "default" },
        experiments: { days: 91, from: "rule" },
      });
    });
  });

  describe("when every organization is asked for", () => {
    /** @scenario "billing.growth_storage lists every Growth organization when asked" */
    it("lists all of them", async () => {
      const page = await service.growthStorage({ input: { includeAll: true } });

      expect(page.items.map((row) => [row.organizationIdEnding, row.leftOutBecause])).toEqual([
        ["norule", null],
        ["rule49", null],
        ["partly", null],
        ["all091", null],
        ["forevr", null],
        ["narrow", null],
        ["others", "other_paid_subscription"],
        ["unpaid", "growth_subscription_unpaid"],
        ["closed", "no_live_growth_subscription"],
        ["licens", "plan_from_licence"],
      ]);
    });
  });
});
