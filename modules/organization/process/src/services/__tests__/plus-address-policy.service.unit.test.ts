/**
 * @vitest-environment node
 * The one-account-per-inbox rule alone (ADR-221): what it reads before it answers, and the gate
 * the Ops overview reports.
 * @see specs/auth/sign-up-one-account-per-inbox.feature
 */
import type { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { MemoryPlusAddressDomainRepository } from "../../repositories/memory/memory.plus-address-domain.repository.ts";
import { PlusAddressPolicyService } from "../plus-address-policy.service.ts";

function ruleWith({
  isSaas,
  restrictEmailAliases,
  licence,
}: {
  isSaas: boolean;
  restrictEmailAliases: boolean;
  licence?: "licensed" | "unlicensed";
}): PlusAddressPolicyService {
  return PlusAddressPolicyService.create({
    allowlist: MemoryPlusAddressDomainRepository.create(),
    accounts: createApiFixture<UserApi>({ findInboxHolders: async () => [] }, "UserApi"),
    isSaas,
    restrictEmailAliases,
    licensing: createApiFixture<LicensingApi>(
      licence === undefined ? {} : { getPlatformSsoLicence: async () => licence },
      "LicensingApi",
    ),
    allowedDomains: [],
    adminEmails: ["owner+root@acme.example"],
  });
}

describe("PlusAddressPolicyService", () => {
  describe("when the address is an exact ADMIN_EMAILS entry", () => {
    it("admits it without asking the gate or looking the inbox up", async () => {
      const rule = ruleWith({ isSaas: false, restrictEmailAliases: true });

      await expect(rule.check({ email: "Owner+Root@acme.example" })).resolves.toEqual({
        allowed: true,
        via: "exempt",
      });
    });
  });

  describe("when the text is no address", () => {
    it("admits it as free without looking anything up", async () => {
      const rule = ruleWith({ isSaas: true, restrictEmailAliases: false });

      await expect(rule.check({ email: "+tag@" })).resolves.toEqual({
        allowed: true,
        via: "free",
      });
    });
  });

  describe("when the Ops overview asks whether the rule applies", () => {
    it("answers yes on Cloud, no on a self-hosted default, and the licence once opted in", async () => {
      await expect(
        ruleWith({ isSaas: true, restrictEmailAliases: false }).enforced(),
      ).resolves.toBe(true);
      await expect(
        ruleWith({ isSaas: false, restrictEmailAliases: false }).enforced(),
      ).resolves.toBe(false);
      await expect(
        ruleWith({ isSaas: false, restrictEmailAliases: true, licence: "licensed" }).enforced(),
      ).resolves.toBe(true);
      await expect(
        ruleWith({ isSaas: false, restrictEmailAliases: true, licence: "unlicensed" }).enforced(),
      ).resolves.toBe(false);
    });
  });
});
