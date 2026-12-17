/**
 * @vitest-environment node
 * @see specs/auth/sign-up-restriction.feature
 * @see specs/auth/sign-up-disposable-email.feature
 * @see specs/auth/sign-up-banned-domains.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import { HandledError } from "@langwatch/handled-error";
import { normaliseBannedDomain, signUpRefusalFor } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { BannedEmailDomainRepository } from "../../repositories/banned-email-domain.repository.ts";
import { MemoryBannedEmailDomainRepository } from "../../repositories/memory/memory.banned-email-domain.repository.ts";
import { MemoryPlusAddressDomainRepository } from "../../repositories/memory/memory.plus-address-domain.repository.ts";
import { PrismaBannedEmailDomainRepository } from "../../repositories/prisma/prisma.banned-email-domain.repository.ts";
import { SignUpPolicyRepository } from "../../repositories/sign-up-policy.repository.ts";
import { PlusAddressPolicyService } from "../plus-address-policy.service.ts";
import { SignUpPolicyService, type SignUpPolicySettings } from "../sign-up-policy.service.ts";
import { unreachableDatabase } from "./support/unreachable-database.ts";

class CountingRepository extends SignUpPolicyRepository {
  invited = new Set<string>();
  organizations = 1;
  reads = 0;

  async findPendingInviteCodes({ email }: { email: string }): Promise<string[]> {
    this.reads++;
    return this.invited.has(email) ? [`code-for-${email}`] : [];
  }

  async hasAnyOrganization(): Promise<boolean> {
    this.reads++;
    return this.organizations > 0;
  }
}

/** A ban as an operator stores it, straight into the memory repository. */
function banOn({
  repository,
  domain,
}: {
  repository: MemoryBannedEmailDomainRepository;
  domain: string;
}) {
  return repository.createAll({
    rows: [
      {
        id: `banned_${domain}`,
        domain,
        reason: null,
        bannedById: "user_ops",
        via: "ops",
        staffAccessRequestId: null,
        createdAt: nowInstant(),
      },
    ],
  });
}

describe("SignUpPolicyService", () => {
  let repository: CountingRepository;
  let banned: MemoryBannedEmailDomainRepository;
  let bannedSource: Pick<BannedEmailDomainRepository, "findAnyOf">;
  let settings: SignUpPolicySettings;
  let accounts: number;
  let operators: Set<string>;
  let proven: Record<string, readonly string[]>;
  let reads: number;

  const policy = () =>
    SignUpPolicyService.create({
      settings,
      repository,
      bannedDomains: bannedSource,
      plusAddresses: PlusAddressPolicyService.create({
        allowlist: MemoryPlusAddressDomainRepository.create(),
        accounts: createApiFixture<UserApi>({ findInboxHolders: async () => [] }, "UserApi"),
        isSaas: true,
        restrictEmailAliases: false,
        licensing: createApiFixture<LicensingApi>(
          { getPlatformSsoLicence: async () => "licensed" },
          "LicensingApi",
        ),
        allowedDomains: settings.allowedDomains,
        adminEmails: settings.adminEmails,
      }),
      authorization: createApiFixture<AuthzApi>({
        can: async ({ principal, permission, scope }) => {
          reads++;
          return (
            permission === "ops:manage" &&
            scope.type === "platform" &&
            principal.type === "user" &&
            operators.has(principal.id)
          );
        },
      }),
      findProvenAddresses: async ({ userId }) => {
        reads++;
        return proven[userId] ?? [];
      },
    });

  beforeEach(() => {
    repository = new CountingRepository();
    banned = MemoryBannedEmailDomainRepository.create();
    bannedSource = banned;
    settings = {
      mode: "open",
      allowedDomains: [],
      adminEmails: [],
      refuseDisposableEmails: false,
    };
    accounts = 1;
    operators = new Set();
    proven = {};
    reads = 0;
  });

  describe("when sign-up is open with no allowed domains", () => {
    /** @scenario "Open sign-up admits anybody" */
    it("admits any address after one read of the banned domains", async () => {
      await expect(
        policy().checkSignUp({ email: "sam@acme.com", hasAnyAccount: accounts > 0 }),
      ).resolves.toEqual({
        allowed: true,
        via: "open",
      });
      expect(repository.reads + reads).toBe(0);
    });

    it("lets any signed-in member create an organization", async () => {
      await expect(
        policy().checkOrganizationCreation({ userId: "user_sam", email: "sam@acme.com" }),
      ).resolves.toEqual({ allowed: true, via: "open" });
      expect(repository.reads + reads).toBe(0);
    });

    it("names no waiting invitation and reads nothing", async () => {
      repository.invited.add("sam@acme.com");
      proven = { user_sam: ["sam@acme.com"] };

      await expect(
        policy().getPendingInvitation({ userId: "user_sam", email: "sam@acme.com" }),
      ).resolves.toEqual({ inviteCode: null });
      expect(repository.reads + reads).toBe(0);
    });
  });

  describe("when sign-up is invite-only", () => {
    beforeEach(() => {
      settings = { ...settings, mode: "invite_only" };
    });

    /** @scenario "Invite-only refuses an address with no invitation" */
    it("refuses an address with no invitation", async () => {
      await expect(
        policy().checkSignUp({ email: "stranger@example.com", hasAnyAccount: accounts > 0 }),
      ).resolves.toEqual({
        allowed: false,
        reason: "invite_only",
      });
    });

    /** @scenario "Invite-only admits an address holding a pending invitation" */
    it("admits an address holding a pending invitation, whatever its case", async () => {
      repository.invited.add("sam@acme.com");

      await expect(
        policy().checkSignUp({ email: "Sam@Acme.com", hasAnyAccount: accounts > 0 }),
      ).resolves.toEqual({
        allowed: true,
        via: "invitation",
      });
    });

    describe("when a signed-in person belongs to no organization", () => {
      it("names the invitation waiting for one of their proven addresses", async () => {
        repository.invited.add("sam@acme.com");
        proven = { user_sam: ["other@acme.com", "Sam@Acme.com"] };

        await expect(
          policy().getPendingInvitation({ userId: "user_sam", email: "other@acme.com" }),
        ).resolves.toEqual({ inviteCode: "code-for-sam@acme.com" });
      });

      it("names none when no address of theirs was invited", async () => {
        proven = { user_stranger: ["stranger@example.com"] };

        await expect(
          policy().getPendingInvitation({ userId: "user_stranger", email: null }),
        ).resolves.toEqual({ inviteCode: null });
      });
    });

    /** @scenario "An address in ADMIN_EMAILS can always sign up" */
    it("admits an address listed in ADMIN_EMAILS", async () => {
      settings = { ...settings, adminEmails: ["Ops@acme.com"] };

      await expect(
        policy().checkSignUp({ email: "ops@acme.com", hasAnyAccount: accounts > 0 }),
      ).resolves.toEqual({
        allowed: true,
        via: "instance_admin",
      });
    });

    describe("when the installation has no accounts", () => {
      beforeEach(() => {
        accounts = 0;
      });

      /** @scenario "The first account on an empty installation is admitted when ADMIN_EMAILS is empty" */
      it("admits the first account when ADMIN_EMAILS is empty", async () => {
        await expect(
          policy().checkSignUp({ email: "founder@acme.com", hasAnyAccount: accounts > 0 }),
        ).resolves.toEqual({
          allowed: true,
          via: "first_account",
        });
      });

      /** @scenario "Setting ADMIN_EMAILS closes the first-account window" */
      it("refuses anybody else once ADMIN_EMAILS names the administrator", async () => {
        settings = { ...settings, adminEmails: ["ops@acme.com"] };

        await expect(
          policy().checkSignUp({ email: "stranger@example.com", hasAnyAccount: accounts > 0 }),
        ).resolves.toEqual({
          allowed: false,
          reason: "invite_only",
        });
      });

      it("still applies the allowed domains to the first account", async () => {
        settings = { ...settings, allowedDomains: ["acme.com"] };

        await expect(
          policy().checkSignUp({ email: "stranger@example.com", hasAnyAccount: accounts > 0 }),
        ).resolves.toEqual({
          allowed: false,
          reason: "domain_not_allowed",
        });
      });
    });

    describe("when a member creates an organization", () => {
      /** @scenario "Invite-only stops a member founding an organization" */
      it("refuses a member who is not an instance administrator", async () => {
        await expect(
          policy().checkOrganizationCreation({ userId: "user_sam", email: "sam@acme.com" }),
        ).resolves.toEqual({ allowed: false, reason: "invite_only" });
        await expect(
          policy().assertOrganizationCreation({ userId: "user_sam", email: "sam@acme.com" }),
        ).rejects.toMatchObject({ code: "organization_creation_restricted" });
      });

      /** @scenario "An instance administrator can create an organization on an invite-only installation" */
      it("lets an address in ADMIN_EMAILS create one", async () => {
        settings = { ...settings, adminEmails: ["ops@acme.com"] };

        await expect(
          policy().checkOrganizationCreation({ userId: "user_ops", email: "OPS@acme.com" }),
        ).resolves.toEqual({ allowed: true, via: "instance_admin" });
      });

      it("lets a platform operator create one", async () => {
        operators.add("user_ops");

        await expect(
          policy().checkOrganizationCreation({ userId: "user_ops", email: "ops@acme.com" }),
        ).resolves.toEqual({ allowed: true, via: "instance_admin" });
      });

      /** @scenario "The first organization on an invite-only installation can be created" */
      it("lets the first organization on the installation be created", async () => {
        repository.organizations = 0;

        await expect(
          policy().checkOrganizationCreation({ userId: "user_founder", email: "founder@acme.com" }),
        ).resolves.toEqual({ allowed: true, via: "first_organization" });
      });
    });
  });

  describe("when allowed domains are set", () => {
    beforeEach(() => {
      settings = { ...settings, allowedDomains: ["acme.com"] };
    });

    /** @scenario "An address outside the allowed domains is refused" */
    it("refuses an address outside them", async () => {
      await expect(
        policy().checkSignUp({ email: "stranger@example.com", hasAnyAccount: accounts > 0 }),
      ).resolves.toEqual({
        allowed: false,
        reason: "domain_not_allowed",
      });
    });

    it("admits an address inside them", async () => {
      await expect(
        policy().checkSignUp({ email: "sam@ACME.com", hasAnyAccount: accounts > 0 }),
      ).resolves.toEqual({
        allowed: true,
        via: "open",
      });
    });

    it("does not admit a subdomain or a look-alike suffix", async () => {
      for (const email of ["sam@eu.acme.com", "sam@notacme.com"]) {
        await expect(policy().checkSignUp({ email, hasAnyAccount: accounts > 0 })).resolves.toEqual(
          {
            allowed: false,
            reason: "domain_not_allowed",
          },
        );
      }
    });

    /** @scenario "An invited address outside the allowed domains is admitted" */
    it("admits an invited address outside them", async () => {
      repository.invited.add("contractor@example.com");

      await expect(
        policy().checkSignUp({ email: "contractor@example.com", hasAnyAccount: accounts > 0 }),
      ).resolves.toEqual({
        allowed: true,
        via: "invitation",
      });
    });
  });

  describe("when the installation refuses disposable email addresses", () => {
    beforeEach(() => {
      settings = { ...settings, refuseDisposableEmails: true };
    });

    /** @scenario "A new address on a disposable email domain is refused" */
    it("refuses a new address on a disposable domain", async () => {
      await expect(
        policy().checkSignUp({ email: "sam@mailinator.com", hasAnyAccount: accounts > 0 }),
      ).resolves.toEqual({ allowed: false, reason: "disposable_email" });
    });

    /** @scenario "A new address on a permanent email domain is admitted" */
    it("admits a permanent domain after one read of the banned domains", async () => {
      const asked = vi.spyOn(banned, "findAnyOf");

      await expect(
        policy().checkSignUp({ email: "sam@acme.com", hasAnyAccount: accounts > 0 }),
      ).resolves.toEqual({ allowed: true, via: "open" });
      expect(repository.reads + reads).toBe(0);
      expect(asked.mock.calls).toEqual([[{ domains: ["acme.com"] }]]);
    });

    /** @scenario "A disposable domain is refused whatever its case and on any subdomain" */
    it("refuses any case or subdomain of a listed domain, and no look-alike", async () => {
      for (const email of [
        "Sam@Mailinator.COM",
        "sam@mx.mailinator.com",
        " sam@guerrillamail.com ",
      ]) {
        await expect(policy().checkSignUp({ email, hasAnyAccount: accounts > 0 })).resolves.toEqual(
          { allowed: false, reason: "disposable_email" },
        );
      }
      await expect(
        policy().checkSignUp({ email: "sam@lookalikemailinator.com", hasAnyAccount: accounts > 0 }),
      ).resolves.toEqual({ allowed: true, via: "open" });
    });

    /** @scenario "An invited address on a disposable domain is admitted" */
    it("admits an invited address on a disposable domain", async () => {
      repository.invited.add("contractor@mailinator.com");

      await expect(
        policy().checkSignUp({ email: "contractor@mailinator.com", hasAnyAccount: accounts > 0 }),
      ).resolves.toEqual({ allowed: true, via: "invitation" });
    });

    /** @scenario "A disposable domain listed in SIGN_UP_ALLOWED_DOMAINS is admitted" */
    it("admits a disposable domain the operator lists in SIGN_UP_ALLOWED_DOMAINS", async () => {
      settings = { ...settings, allowedDomains: ["mailinator.com"] };

      await expect(
        policy().checkSignUp({ email: "sam@mailinator.com", hasAnyAccount: accounts > 0 }),
      ).resolves.toEqual({ allowed: true, via: "open" });
    });

    /** @scenario "An address in ADMIN_EMAILS on a disposable domain is admitted" */
    it("admits a disposable address the operator lists in ADMIN_EMAILS", async () => {
      settings = { ...settings, adminEmails: ["Ops@Mailinator.com"] };

      await expect(
        policy().checkSignUp({ email: "ops@mailinator.com", hasAnyAccount: accounts > 0 }),
      ).resolves.toEqual({ allowed: true, via: "instance_admin" });
    });

    describe("when an invite-only installation with no ADMIN_EMAILS has no accounts", () => {
      beforeEach(() => {
        settings = { ...settings, mode: "invite_only" };
        accounts = 0;
      });

      /** @scenario "The first account on an empty invite-only installation is refused on a disposable domain" */
      it("refuses a disposable first account before the first-account window", async () => {
        await expect(
          policy().checkSignUp({ email: "founder@mailinator.com", hasAnyAccount: accounts > 0 }),
        ).resolves.toEqual({ allowed: false, reason: "disposable_email" });
        await expect(
          policy().checkSignUp({ email: "founder@acme.com", hasAnyAccount: accounts > 0 }),
        ).resolves.toEqual({ allowed: true, via: "first_account" });
      });
    });
  });

  describe("when the installation allows disposable email addresses", () => {
    /** @scenario "An installation that allows disposable addresses admits them" */
    it("admits an address on a disposable domain", async () => {
      await expect(
        policy().checkSignUp({ email: "sam@mailinator.com", hasAnyAccount: accounts > 0 }),
      ).resolves.toEqual({ allowed: true, via: "open" });
      expect(repository.reads + reads).toBe(0);
    });
  });

  describe("when an operator banned a domain", () => {
    beforeEach(async () => {
      await banOn({ repository: banned, domain: "spam-one.example" });
    });

    /** @scenario "A new address on a banned domain is refused as a disposable address" */
    /** @scenario "A banned domain is called banned on the card, and the person sees the usual refusal" */
    it("refuses a new address on it as banned, which the person sees as the disposable refusal", async () => {
      await expect(
        policy().checkSignUp({ email: "sam@spam-one.example", hasAnyAccount: accounts > 0 }),
      ).resolves.toEqual({ allowed: false, reason: "banned_domain" });
      expect(signUpRefusalFor({ reason: "banned_domain" }).code).toBe(
        signUpRefusalFor({ reason: "disposable_email" }).code,
      );
    });

    /** @scenario "A subdomain of a banned domain is refused and a look-alike is admitted" */
    it("refuses any case or subdomain of it, and no look-alike", async () => {
      await expect(
        policy().checkSignUp({ email: "Sam@MX.Spam-One.example", hasAnyAccount: accounts > 0 }),
      ).resolves.toEqual({ allowed: false, reason: "banned_domain" });
      await expect(
        policy().checkSignUp({ email: "sam@notspam-one.example", hasAnyAccount: accounts > 0 }),
      ).resolves.toEqual({ allowed: true, via: "open" });
    });

    /** @scenario "A ban typed in full-width letters refuses the ASCII address" */
    it("refuses an ASCII address on a domain banned in full-width letters", async () => {
      await banOn({
        repository: banned,
        domain: normaliseBannedDomain({ raw: "ｓｐａｍ-two.example" }),
      });

      await expect(
        policy().checkSignUp({ email: "sam@spam-two.example", hasAnyAccount: accounts > 0 }),
      ).resolves.toEqual({ allowed: false, reason: "banned_domain" });
    });

    /** @scenario "A Unicode address is matched against its domain's ASCII form" */
    it("refuses a Unicode address on a domain banned in its ASCII form", async () => {
      await banOn({ repository: banned, domain: "xn--bcher-kva.example" });

      await expect(
        policy().checkSignUp({ email: "sam@mail.Bücher.example", hasAnyAccount: accounts > 0 }),
      ).resolves.toEqual({ allowed: false, reason: "banned_domain" });
      for (const email of ["sam@ｓpam-one.example", "sam@spam-one。example"]) {
        await expect(
          policy().checkSignUp({ email, hasAnyAccount: accounts > 0 }),
          email,
        ).resolves.toEqual({ allowed: false, reason: "banned_domain" });
      }
    });

    /** @scenario "A banned domain is refused when the installation allows disposable addresses" */
    it("refuses it whatever SIGN_UP_DISPOSABLE_EMAILS says", async () => {
      expect(settings.refuseDisposableEmails).toBe(false);

      await expect(
        policy().checkSignUp({ email: "sam@spam-one.example", hasAnyAccount: accounts > 0 }),
      ).resolves.toEqual({ allowed: false, reason: "banned_domain" });
    });

    /** @scenario "An invited address on a banned domain is admitted" */
    it("admits an invited address on it", async () => {
      repository.invited.add("contractor@spam-one.example");

      await expect(
        policy().checkSignUp({
          email: "contractor@spam-one.example",
          hasAnyAccount: accounts > 0,
        }),
      ).resolves.toEqual({ allowed: true, via: "invitation" });
    });

    /** @scenario "A banned domain listed in SIGN_UP_ALLOWED_DOMAINS is admitted" */
    it("admits it when SIGN_UP_ALLOWED_DOMAINS lists it, without reading the list", async () => {
      settings = { ...settings, allowedDomains: ["spam-one.example"] };
      const asked = vi.spyOn(banned, "findAnyOf");

      await expect(
        policy().checkSignUp({ email: "sam@spam-one.example", hasAnyAccount: accounts > 0 }),
      ).resolves.toEqual({ allowed: true, via: "open" });
      expect(asked).not.toHaveBeenCalled();
    });

    /** @scenario "An unbanned domain is admitted again" */
    it("admits it again once it is unbanned", async () => {
      await banned.deleteByDomain({ domain: "spam-one.example" });

      await expect(
        policy().checkSignUp({ email: "sam@spam-one.example", hasAnyAccount: accounts > 0 }),
      ).resolves.toEqual({ allowed: true, via: "open" });
    });
  });

  describe("when sign-up is open and a permanent address signs up", () => {
    /** @scenario "Open sign-up reads the banned domains once for a permanent address" */
    it("asks the banned list once for the domain and each parent above the suffix", async () => {
      const asked = vi.spyOn(banned, "findAnyOf");

      await expect(
        policy().checkSignUp({ email: "sam@eu.mail.acme.io", hasAnyAccount: accounts > 0 }),
      ).resolves.toEqual({ allowed: true, via: "open" });
      expect(asked.mock.calls).toEqual([
        [{ domains: ["eu.mail.acme.io", "mail.acme.io", "acme.io"] }],
      ]);
      expect(repository.reads + reads).toBe(0);
    });
  });

  describe("when the banned domain list cannot be read", () => {
    beforeEach(() => {
      bannedSource = PrismaBannedEmailDomainRepository.create(unreachableDatabase());
    });

    /** @scenario "A sign-up fails as an unknown error when the banned domains cannot be read" */
    it("fails with the store's own error, never a handled refusal of the address", async () => {
      const failure = await policy()
        .checkSignUp({ email: "sam@acme.io", hasAnyAccount: accounts > 0 })
        .then(
          () => null,
          (error: unknown) => error,
        );

      expect(failure).toBeInstanceOf(Error);
      expect(HandledError.isHandled(failure)).toBe(false);
    });

    /** @scenario "An exempt address still signs up when the banned domains cannot be read" */
    it("admits an ADMIN_EMAILS address and an invited one, as before the read", async () => {
      settings = { ...settings, adminEmails: ["Ops@acme.io"] };
      repository.invited.add("contractor@acme.io");

      await expect(
        policy().checkSignUp({ email: "ops@acme.io", hasAnyAccount: accounts > 0 }),
      ).resolves.toEqual({ allowed: true, via: "instance_admin" });
      await expect(
        policy().checkSignUp({ email: "contractor@acme.io", hasAnyAccount: accounts > 0 }),
      ).resolves.toEqual({ allowed: true, via: "invitation" });
    });
  });
});
