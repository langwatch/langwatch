/**
 * Every company a person founds goes through the company-name check (ADR-223 decision 8):
 * onboarding's first company and the organization switcher both reach this one door.
 * @see specs/auth/sign-up-screening.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryOrganizationMembershipRepository } from "../../repositories/memory/memory.organization-membership.repository.ts";
import { MemoryOrganizationDatabase } from "../../repositories/memory/memory.organization.database.ts";
import {
  OrganizationProvisioningService,
  type OrganizationCompanyNameCheck,
} from "../organization-provisioning.service.ts";

function founding({ companyNames }: { companyNames: OrganizationCompanyNameCheck }) {
  const memory = MemoryOrganizationDatabase.create();
  const reported: unknown[] = [];
  const service = OrganizationProvisioningService.create({
    repository: MemoryOrganizationMembershipRepository.create({ memory }),
    creations: { created: async () => undefined, reportError: (error) => reported.push(error) },
    testArrivals: { standingFor: async () => ({ testing: false }) },
    memberNotices: { memberRemoved: async () => undefined },
    companyNames,
  });
  return { service, reported, memory };
}

describe("OrganizationProvisioningService.createAndAssign", () => {
  describe("when a person founds a company", () => {
    /** @scenario "Every way to create a company asks the company-name check, and a failed check never stops the company" */
    it("asks the company-name check once with the founder and the company name", async () => {
      const asked: { userId: string; companyName: string }[] = [];
      const { service } = founding({
        companyNames: {
          screenCompany: async (input) => {
            asked.push(input);
          },
        },
      });

      const created = await service.createAndAssign({ userId: "user_sam", orgName: "acme1003" });

      expect(created.organization.name).toBe("acme1003");
      expect(asked).toEqual([{ userId: "user_sam", companyName: "acme1003" }]);
    });
  });

  describe("when the company-name check fails", () => {
    /** @scenario "Every way to create a company asks the company-name check, and a failed check never stops the company" */
    it("reports it and still creates the company", async () => {
      const { service, reported } = founding({
        companyNames: {
          screenCompany: async () => {
            throw new Error("screening store unreachable");
          },
        },
      });

      const created = await service.createAndAssign({ userId: "user_sam", orgName: "Northwind" });

      expect(created.organization.name).toBe("Northwind");
      expect(reported).toHaveLength(1);
    });
  });
});
