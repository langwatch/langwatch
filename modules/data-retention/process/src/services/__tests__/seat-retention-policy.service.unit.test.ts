/**
 * @vitest-environment node
 * A Growth Seat activation sets the retention the buyer picked at upgrade.
 * @see specs/billing/retention-at-upgrade.feature
 */
import {
  GROWTH_INCLUDED_RETENTION_DAYS,
  type RetentionCategory,
  retentionCategories,
  type RetentionPolicy,
} from "@langwatch/data-retention-contract";
import { describe, expect, it } from "vitest";

import { SeatRetentionPolicyService } from "../seat-retention-policy.service.ts";

const ORGANIZATION_ID = "org_acme";

type Row = { category: RetentionCategory; retentionDays: number };

function organizationRules(existing: Row[] = [], savedAfterRead: Row[] = []) {
  const rows = new Map<RetentionCategory, number>(
    existing.map((row) => [row.category, row.retentionDays]),
  );
  const asPolicy = ([category, retentionDays]: [RetentionCategory, number]): RetentionPolicy => ({
    id: `policy-${category}`,
    organizationId: ORGANIZATION_ID,
    scopeType: "ORGANIZATION",
    scopeId: ORGANIZATION_ID,
    category,
    retentionDays,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  });
  return {
    rows,
    rules: {
      listOrganizationRules: async () => {
        const read = [...rows.entries()].map(asPolicy);
        for (const row of savedAfterRead) rows.set(row.category, row.retentionDays);
        return read;
      },
      fillForScope: async (input: { category: RetentionCategory; retentionDays: number }) => {
        const days = rows.get(input.category) ?? input.retentionDays;
        rows.set(input.category, days);
        return asPolicy([input.category, days]);
      },
      setForScope: async (input: { category: RetentionCategory; retentionDays: number }) => {
        rows.set(input.category, input.retentionDays);
        return asPolicy([input.category, input.retentionDays]);
      },
    },
  };
}

describe("SeatRetentionPolicyService", () => {
  describe("when the checkout carried a Growth retention pick", () => {
    /** @scenario "The paid activation sets the picked retention on the organization" */
    it("sets every category of the organization to the pick, over an existing value", async () => {
      const store = organizationRules([{ category: "traces", retentionDays: 49 }]);
      const service = SeatRetentionPolicyService.create({ rules: store.rules });

      await service.applyActivationRetention({
        organizationId: ORGANIZATION_ID,
        retentionDays: 182,
      });

      for (const category of retentionCategories) {
        expect(store.rows.get(category)).toBe(182);
      }
    });
  });

  describe("when the organization already keeps some data longer than the pick", () => {
    /** @scenario "A shorter pick never shortens a longer existing retention" */
    it("keeps the longer rules and fills only the missing category", async () => {
      const store = organizationRules([
        { category: "traces", retentionDays: 371 },
        { category: "scenarios", retentionDays: 0 },
      ]);
      const service = SeatRetentionPolicyService.create({ rules: store.rules });

      await service.applyActivationRetention({
        organizationId: ORGANIZATION_ID,
        retentionDays: 91,
      });

      expect(store.rows.get("traces")).toBe(371);
      expect(store.rows.get("scenarios")).toBe(0);
      expect(store.rows.get("experiments")).toBe(91);
    });
  });

  describe("when the checkout carried a value that is not a Growth option", () => {
    /** @scenario "A retention that is not a Growth option is ignored" */
    it("provisions what Growth includes for the categories that have none", async () => {
      const store = organizationRules([{ category: "traces", retentionDays: 63 }]);
      const service = SeatRetentionPolicyService.create({ rules: store.rules });

      await service.applyActivationRetention({
        organizationId: ORGANIZATION_ID,
        retentionDays: 40,
      });

      expect(store.rows.get("traces")).toBe(63);
      expect(store.rows.get("scenarios")).toBe(GROWTH_INCLUDED_RETENTION_DAYS);
      expect(store.rows.get("experiments")).toBe(GROWTH_INCLUDED_RETENTION_DAYS);
    });
  });

  describe("when the organization saves a rule while the activation is running", () => {
    /** @scenario "A rule saved while Growth starts is kept" */
    it.each([
      { retentionDays: undefined, kept: 63, forever: 0 },
      { retentionDays: 182, kept: 182, forever: 0 },
    ])("keeps it unless the pick $retentionDays is longer", async (expected) => {
      const store = organizationRules(
        [],
        [
          { category: "traces", retentionDays: 63 },
          { category: "scenarios", retentionDays: 0 },
        ],
      );
      const service = SeatRetentionPolicyService.create({ rules: store.rules });

      const provisioned = await service.applyActivationRetention({
        organizationId: ORGANIZATION_ID,
        retentionDays: expected.retentionDays,
      });

      expect(store.rows.get("traces")).toBe(expected.kept);
      expect(store.rows.get("scenarios")).toBe(expected.forever);
      expect(provisioned).toEqual(
        retentionCategories.map((category) => ({
          category,
          retentionDays: store.rows.get(category),
        })),
      );
    });
  });

  describe("when an organization that has its own rules pays without a pick", () => {
    /** @scenario "A payment without a pick keeps every rule the organization already has" */
    it("keeps 49, 63 and forever as they are", async () => {
      const store = organizationRules([
        { category: "traces", retentionDays: 49 },
        { category: "scenarios", retentionDays: 63 },
        { category: "experiments", retentionDays: 0 },
      ]);
      const service = SeatRetentionPolicyService.create({ rules: store.rules });

      await service.applyActivationRetention({ organizationId: ORGANIZATION_ID });

      expect(Object.fromEntries(store.rows)).toEqual({ traces: 49, scenarios: 63, experiments: 0 });
    });
  });
});
