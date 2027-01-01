/** @see modules/staff-access/specs/staff-access-functions-billing.feature */
import { retentionCategories, type RetentionPolicy } from "@langwatch/data-retention-contract";
import type { BillingGrowthPlanFact } from "@langwatch/enterprise-billing-contract";
import { describe, expect, it } from "vitest";

import { StaffAccessBillingGrowthStorageReadsService } from "../staff-access-billing-growth-storage-reads.service.ts";

const AT = Date.parse("2026-12-01T00:00:00Z");

/** An organization's own days per category (null: no rule), its narrower rules and projects. */
type Organization = {
  own?: readonly (number | null)[];
  narrower?: readonly Pick<RetentionPolicy, "scopeType" | "category" | "retentionDays">[];
  projects?: number;
};

function readsOver(organizations: Record<string, Organization>) {
  const plans = Object.keys(organizations).map((organizationId, index): BillingGrowthPlanFact => ({
    organizationId,
    plan: "seat",
    startedAt: AT + index,
    createdAt: AT,
  }));
  const rulesOf = (organizationId: string): RetentionPolicy[] => {
    const { own = [], narrower = [] } = organizations[organizationId] ?? {};
    const rules = [
      ...retentionCategories.flatMap((category, index) => {
        const retentionDays = own[index] ?? null;
        return retentionDays === null
          ? []
          : [{ scopeType: "ORGANIZATION" as const, category, retentionDays }];
      }),
      ...narrower,
    ];
    return rules.map((rule, index) => ({
      ...rule,
      id: `${organizationId}_${index}`,
      organizationId,
      scopeId: rule.scopeType === "ORGANIZATION" ? organizationId : `scope_${index}`,
      createdAt: new Date(AT),
      updatedAt: new Date(AT),
    }));
  };
  return StaffAccessBillingGrowthStorageReadsService.create({
    billing: { findActiveGrowthPlans: async () => plans },
    dataRetention: {
      getPlatformDefaultRetentionDays: () => 49,
      listOrganizationRules: async ({ organizationId }) => rulesOf(organizationId),
    },
    projects: {
      findLiveNonGovernanceIdsByOrganization: async ({ organizationId }) =>
        Array.from({ length: organizations[organizationId]?.projects ?? 1 }, (_, n) => `p${n}`),
    },
  });
}

const fleet = {
  org_noproj: { projects: 0 },
  org_rule49: { own: [49, 49, 49], projects: 2 },
  org_partly: {
    own: [63, null, 49],
    narrower: [
      { scopeType: "TEAM", category: "traces", retentionDays: 91 },
      { scopeType: "TEAM", category: "scenarios", retentionDays: 0 },
      { scopeType: "PROJECT", category: "traces", retentionDays: 49 },
      { scopeType: "PROJECT", category: "traces", retentionDays: 49 },
      { scopeType: "TEAM", category: "traces", retentionDays: 63 },
    ],
  },
  org_all091: { own: [91, 91, 91] },
  org_own063: { own: [63, 63, 63] },
  org_forevr: { own: [0, 0, 0] },
  org_narrow: {
    own: [91, 91, 91],
    narrower: [{ scopeType: "PROJECT", category: "traces", retentionDays: 49 }],
  },
} satisfies Record<string, Organization>;

describe("given Growth organizations on the default, the included and their own days", () => {
  describe("when the function is read", () => {
    /** @scenario "billing.growth_storage counts every Growth organization in one group" */
    it("lists those with a category at the default days and counts the rest", async () => {
      const page = await readsOver(fleet).growthStorage({ input: {} });

      expect(page.items.map((row) => row.organizationIdEnding)).toEqual([
        "noproj",
        "rule49",
        "partly",
      ]);
      expect(page.totals).toEqual({
        organizations: 7,
        atDefaultDays: 3,
        atDefaultDaysWithoutRules: 1,
        atDefaultDaysWithoutProjects: 1,
        atIncludedDays: 2,
        atOwnDays: 2,
        narrowerAtDefaultDays: 1,
      });
      expect(page.items[2]).toMatchObject({
        storedDays: {
          traces: { days: 63, from: "rule" },
          scenarios: { days: 49, from: "default" },
          experiments: { days: 49, from: "rule" },
        },
        shorterRules: [
          { level: "project", category: "traces", days: 49, rules: 2 },
          { level: "team", category: "traces", days: 63, rules: 1 },
        ],
      });
    });
  });

  describe("when every organization is asked for", () => {
    /** @scenario "billing.growth_storage lists every Growth organization when asked" */
    it("lists all of them with the same totals", async () => {
      const service = readsOver(fleet);

      const [listed, all] = await Promise.all([
        service.growthStorage({ input: {} }),
        service.growthStorage({ input: { includeAll: true } }),
      ]);

      expect(all.items).toHaveLength(7);
      expect(all.totals).toEqual(listed.totals);
    });
  });
});
