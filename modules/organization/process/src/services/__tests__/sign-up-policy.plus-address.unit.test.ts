/**
 * @vitest-environment node
 * The plus-address rule as the sign-up policy asks it first (ADR-221), over the memory allowlist
 * and a licence gate that answers as Cloud unless a case says otherwise.
 * @see specs/auth/sign-up-plus-address.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import { HandledError } from "@langwatch/handled-error";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MemoryBannedEmailDomainRepository } from "../../repositories/memory/memory.banned-email-domain.repository.ts";
import { MemoryPlusAddressDomainRepository } from "../../repositories/memory/memory.plus-address-domain.repository.ts";
import type { PlusAddressDomainRepository } from "../../repositories/plus-address-domain.repository.ts";
import { PrismaPlusAddressDomainRepository } from "../../repositories/prisma/prisma.plus-address-domain.repository.ts";
import { SignUpPolicyRepository } from "../../repositories/sign-up-policy.repository.ts";
import { PlusAddressPolicyService } from "../plus-address-policy.service.ts";
import { SignUpPolicyService, type SignUpPolicySettings } from "../sign-up-policy.service.ts";
import { unreachableDatabase } from "./support/unreachable-database.ts";

/** The invitations the policy reads, held in a set. */
class InvitedAddresses extends SignUpPolicyRepository {
  invited = new Set<string>();

  async findPendingInviteCodes({ email }: { email: string }): Promise<string[]> {
    return this.invited.has(email) ? [`code-for-${email}`] : [];
  }

  async hasAnyOrganization(): Promise<boolean> {
    return true;
  }
}

/** An allowlisted domain as an operator stores it, straight into the memory repository. */
function allowOn({
  repository,
  domain,
}: {
  repository: MemoryPlusAddressDomainRepository;
  domain: string;
}) {
  return repository.createAll({
    rows: [
      {
        id: `plus_${domain}`,
        domain,
        reason: null,
        allowedById: "user_ops",
        via: "ops",
        staffAccessRequestId: null,
        createdAt: nowInstant(),
      },
    ],
  });
}

describe("SignUpPolicyService plus-address rule", () => {
  let invitations: InvitedAddresses;
  let allowlist: MemoryPlusAddressDomainRepository;
  let allowlistSource: Pick<PlusAddressDomainRepository, "findAnyOf">;
  let settings: SignUpPolicySettings;
  let licensing: Pick<LicensingApi, "getPlatformSsoLicence" | "isPlatformSsoLicensed">;
  let licenceChecks: number;

  const policy = () =>
    SignUpPolicyService.create({
      settings,
      repository: invitations,
      bannedDomains: MemoryBannedEmailDomainRepository.create(),
      plusAddresses: PlusAddressPolicyService.create({
        allowlist: allowlistSource,
        accounts: createApiFixture<UserApi>({}, "UserApi"),
        licensing,
        allowedDomains: settings.allowedDomains,
        adminEmails: settings.adminEmails,
      }),
      authorization: createApiFixture<AuthzApi>({}, "AuthzApi"),
      findProvenAddresses: async () => [],
    });
  const signUp = (email: string) => policy().checkSignUp({ email, hasAnyAccount: true });
  // Like licensing's own: the boolean read logs a failure and denies, the licence read throws.
  const licensedAs = (answer: () => Promise<boolean>) =>
    createApiFixture<LicensingApi>(
      {
        isPlatformSsoLicensed: async () => {
          licenceChecks++;
          return answer().catch(() => false);
        },
        getPlatformSsoLicence: async () => {
          licenceChecks++;
          return (await answer()) ? "licensed" : "unlicensed";
        },
      },
      "LicensingApi",
    );

  beforeEach(() => {
    invitations = new InvitedAddresses();
    allowlist = MemoryPlusAddressDomainRepository.create();
    allowlistSource = allowlist;
    settings = { mode: "open", allowedDomains: [], adminEmails: [], refuseDisposableEmails: false };
    licenceChecks = 0;
    licensing = licensedAs(async () => true);
  });

  describe("when sign-up is open with no allowed domains", () => {
    /** @scenario "A plus address on a domain off the allowlist is refused on the default installation" */
    it("refuses a plus address off the allowlist as a plus address", async () => {
      await expect(signUp("sam+trial@mailbox.example")).resolves.toEqual({
        allowed: false,
        reason: "plus_address",
      });
    });
  });

  describe("when the domain is allowlisted", () => {
    beforeEach(async () => {
      await allowOn({ repository: allowlist, domain: "acme-labs.example" });
      await allowOn({ repository: allowlist, domain: "langwatch.ai" });
    });

    /** @scenario "A plus address on an allowlisted domain is admitted" */
    it("admits a plus address on it", async () => {
      await expect(signUp("sam+qa@acme-labs.example")).resolves.toEqual({
        allowed: true,
        via: "open",
      });
    });

    /** @scenario "A subdomain of an allowlisted domain is admitted and a look-alike is refused" */
    it("admits a subdomain of it and refuses a look-alike", async () => {
      await expect(signUp("sam+qa@eu.langwatch.ai")).resolves.toEqual({
        allowed: true,
        via: "open",
      });
      await expect(signUp("sam+qa@notlangwatch.ai")).resolves.toEqual({
        allowed: false,
        reason: "plus_address",
      });
    });

    /** @scenario "The allowlist match ignores case" */
    it("admits the address whatever its case", async () => {
      await expect(signUp("Sam+QA@LangWatch.AI")).resolves.toEqual({
        allowed: true,
        via: "open",
      });
    });
  });

  describe("when the plus address holds a pending invitation", () => {
    /** @scenario "A pending invitation does not admit a plus address off the allowlist" */
    it("refuses it as a plus address on an invite-only installation and an open one", async () => {
      invitations.invited.add("kim+2@mailbox.example");

      await expect(signUp("kim+2@mailbox.example")).resolves.toEqual({
        allowed: false,
        reason: "plus_address",
      });
      settings = { ...settings, mode: "invite_only" };
      await expect(signUp("kim+2@mailbox.example")).resolves.toEqual({
        allowed: false,
        reason: "plus_address",
      });
    });
  });

  describe("when ADMIN_EMAILS lists the exact plus address", () => {
    /** @scenario "An exact address in ADMIN_EMAILS is admitted" */
    it("admits that address and refuses another tag on the same mailbox", async () => {
      settings = { ...settings, mode: "invite_only", adminEmails: ["Owner+Root@acme.example"] };

      await expect(signUp("owner+root@acme.example")).resolves.toEqual({
        allowed: true,
        via: "instance_admin",
      });
      await expect(signUp("owner+other@acme.example")).resolves.toEqual({
        allowed: false,
        reason: "plus_address",
      });
    });
  });

  describe("when SIGN_UP_ALLOWED_DOMAINS lists the domain", () => {
    /** @scenario "A domain in SIGN_UP_ALLOWED_DOMAINS counts as allowlisted" */
    it("admits a plus address on it without reading the allowlist", async () => {
      settings = { ...settings, allowedDomains: ["acme.example"] };
      const asked = vi.spyOn(allowlist, "findAnyOf");

      await expect(signUp("sam+qa@acme.example")).resolves.toEqual({
        allowed: true,
        via: "open",
      });
      expect(asked).not.toHaveBeenCalled();
    });
  });

  describe("when the allowlist cannot be read", () => {
    /** @scenario "A sign-up fails as an unknown error when the allowlist cannot be read" */
    it("fails with the store's own error, never a refusal of the address", async () => {
      allowlistSource = PrismaPlusAddressDomainRepository.create(unreachableDatabase());

      const failure = await signUp("sam+trial@acme.example").then(
        () => null,
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(Error);
      expect(HandledError.isHandled(failure)).toBe(false);
    });
  });

  describe("when the installation is self-hosted", () => {
    /** @scenario "A sign-up fails as an unknown error when the licence cannot be checked" */
    it("fails a plus address when the licence cannot be checked, and admits a plain one unasked", async () => {
      licensing = licensedAs(async () => {
        throw new Error("licence store unreachable");
      });

      const failure = await signUp("sam+trial@mailbox.example").then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(Error);
      expect(HandledError.isHandled(failure)).toBe(false);

      licenceChecks = 0;
      await expect(signUp("sam@mailbox.example")).resolves.toEqual({
        allowed: true,
        via: "open",
      });
      expect(licenceChecks).toBe(0);
    });

    /** @scenario "An unlicensed self-hosted installation admits plus addresses as before" */
    it("admits a plus address when no licence permits the platform", async () => {
      licensing = licensedAs(async () => false);

      await expect(signUp("sam+trial@mailbox.example")).resolves.toEqual({
        allowed: true,
        via: "open",
      });
    });

    /** @scenario "A licensed self-hosted installation refuses a plus address off the allowlist" */
    it("refuses a plus address off the allowlist when a licence permits the platform", async () => {
      licensing = licensedAs(async () => true);

      await expect(signUp("sam+trial@mailbox.example")).resolves.toEqual({
        allowed: false,
        reason: "plus_address",
      });
      expect(licenceChecks).toBe(1);
    });
  });
});
