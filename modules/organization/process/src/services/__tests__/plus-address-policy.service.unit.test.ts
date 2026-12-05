/**
 * @vitest-environment node
 * The plus-address rule alone (ADR-221): a plain address is answered without a read, and the
 * check invitations and SCIM ask reads the plus tag and its domain, never an account.
 * @see specs/auth/sign-up-plus-address.feature
 */
import type { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";
import { describe, expect, it, vi } from "vitest";

import { MemoryPlusAddressDomainRepository } from "../../repositories/memory/memory.plus-address-domain.repository.ts";
import { PlusAddressPolicyService } from "../plus-address-policy.service.ts";

describe("PlusAddressPolicyService", () => {
  describe("when the address holds no plus tag", () => {
    /** @scenario "A plain address does not read the allowlist" */
    it("admits it without asking the licence gate or reading the allowlist", async () => {
      const allowlist = MemoryPlusAddressDomainRepository.create();
      const read = vi.spyOn(allowlist, "findAnyOf");
      const rule = PlusAddressPolicyService.create({
        allowlist,
        accounts: createApiFixture<UserApi>({}, "UserApi"),
        licensing: createApiFixture<LicensingApi>({}, "LicensingApi"),
        allowedDomains: [],
        adminEmails: [],
      });

      await expect(rule.check({ email: "sam@mailbox.example" })).resolves.toEqual({
        allowed: true,
        via: "not_plus",
      });
      expect(read).not.toHaveBeenCalled();
    });
  });

  describe("when the plus tag sits in the domain, not the local part", () => {
    it("answers it as a plain address", async () => {
      const rule = PlusAddressPolicyService.create({
        allowlist: MemoryPlusAddressDomainRepository.create(),
        accounts: createApiFixture<UserApi>({}, "UserApi"),
        licensing: createApiFixture<LicensingApi>({}, "LicensingApi"),
        allowedDomains: [],
        adminEmails: [],
      });

      await expect(rule.check({ email: "sam@a+b.example" })).resolves.toEqual({
        allowed: true,
        via: "not_plus",
      });
    });
  });

  describe("when SIGN_UP_ALLOWED_DOMAINS names a domain in Unicode", () => {
    /** @scenario "A Unicode domain in SIGN_UP_ALLOWED_DOMAINS counts as allowlisted in its ASCII form" */
    it("admits a plus address on that domain, typed in ASCII or in Unicode", async () => {
      const rule = PlusAddressPolicyService.create({
        allowlist: MemoryPlusAddressDomainRepository.create(),
        accounts: createApiFixture<UserApi>({}, "UserApi"),
        licensing: onCloud(),
        allowedDomains: ["Bücher.example"],
        adminEmails: [],
      });

      await expect(rule.check({ email: "reader+tag@xn--bcher-kva.example" })).resolves.toEqual({
        allowed: true,
        via: "allowlisted",
      });
      await expect(rule.check({ email: "reader+tag@bücher.example" })).resolves.toEqual({
        allowed: true,
        via: "allowlisted",
      });
    });
  });

  describe("when ADMIN_EMAILS lists the exact plus address", () => {
    /** @scenario "SCIM provisioning admits an exact address in ADMIN_EMAILS" */
    it("admits it on the plus-address check SCIM asks and on the sign-up rule, and no other", async () => {
      const rule = PlusAddressPolicyService.create({
        allowlist: MemoryPlusAddressDomainRepository.create(),
        accounts: createApiFixture<UserApi>({}, "UserApi"),
        licensing: onCloud(),
        allowedDomains: [],
        adminEmails: ["Owner+Root@acme.example"],
      });

      await expect(rule.checkPlusAddress({ email: "owner+root@ACME.example" })).resolves.toEqual({
        allowed: true,
        via: "allowlisted",
      });
      await expect(rule.check({ email: "owner+root@acme.example" })).resolves.toEqual({
        allowed: true,
        via: "allowlisted",
      });
      await expect(rule.checkPlusAddress({ email: "owner+other@acme.example" })).resolves.toEqual({
        allowed: false,
        reason: "plus_address",
        domain: "acme.example",
      });
    });
  });

  describe("when an invitation or SCIM asks about a Gmail address", () => {
    /** @scenario "SCIM provisioning does not ask the Gmail rule" */
    it("answers by the plus tag and its domain alone, looking no account up", async () => {
      const rule = PlusAddressPolicyService.create({
        allowlist: MemoryPlusAddressDomainRepository.create(),
        accounts: createApiFixture<UserApi>({}, "UserApi"),
        licensing: onCloud(),
        allowedDomains: [],
        adminEmails: [],
      });

      await expect(rule.checkPlusAddress({ email: "j.ohn@gmail.com" })).resolves.toEqual({
        allowed: true,
        via: "not_plus",
      });
      await expect(rule.checkPlusAddress({ email: "j.ohn+x@gmail.com" })).resolves.toEqual({
        allowed: false,
        reason: "plus_address",
        domain: "gmail.com",
      });
    });
  });
});

function onCloud() {
  return createApiFixture<LicensingApi>(
    { getPlatformSsoLicence: async () => "licensed" },
    "LicensingApi",
  );
}
