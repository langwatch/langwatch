/**
 * @vitest-environment node
 * An invitation never tells whether a Gmail mailbox has an account: a Gmail spelling of a held
 * mailbox is invited like any address, and the sign-up doors refuse the account after proof.
 * @see specs/auth/sign-up-gmail-alias.feature
 */
import type { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";
import { beforeEach, describe, expect, it } from "vitest";

import { MemoryOrganizationUserDirectoryRepository } from "../../../../repositories/memory/memory.organization-user-directory.repository.ts";
import { MemoryOrganizationDatabase } from "../../../../repositories/memory/memory.organization.database.ts";
import { memoryOrganizationRepositories } from "../../../../repositories/memory/memory.organization.repositories.ts";
import { MemoryPlusAddressDomainRepository } from "../../../../repositories/memory/memory.plus-address-domain.repository.ts";
import type { OrganizationInviteRepository } from "../../../../repositories/organization-invite.repository.ts";
import { PlusAddressPolicyService } from "../../../../services/plus-address-policy.service.ts";
import type { InviteSendThrottleService } from "../invite-send-throttle.service.ts";
import type { InviteService } from "../invite.service.ts";
import { OrganizationInvitationsService } from "../organization-invitations.service.ts";

describe("OrganizationInvitationsService Gmail spellings", () => {
  let memory: MemoryOrganizationDatabase;
  let repositories: ReturnType<typeof memoryOrganizationRepositories>;
  let written: string[];
  let lookups: string[];

  const invitations = () => {
    const directory = MemoryOrganizationUserDirectoryRepository.create({ memory });
    return OrganizationInvitationsService.create({
      invites: createApiFixture<InviteService>(
        {
          createInvites: async ({ invites }) => {
            written.push(...invites.map(({ email }) => email));
            const organization = await repositories.invite.getOrganizationWithMembers({
              organizationId: "org_acme",
            });
            return { organization, invites: [] };
          },
        },
        "InviteService",
      ),
      repository: createApiFixture<OrganizationInviteRepository>(
        {},
        "OrganizationInviteRepository",
      ),
      throttle: createApiFixture<InviteSendThrottleService>({}, "InviteSendThrottleService"),
      baseHost: "https://app.acme.example",
      identity: createApiFixture({}, "IdentityApi"),
      userDirectory: directory,
      notices: createApiFixture({}, "SeatLimitNoticeService"),
      plusAddresses: PlusAddressPolicyService.create({
        allowlist: MemoryPlusAddressDomainRepository.create(),
        accounts: createApiFixture<UserApi>(
          {
            findGmailMailboxHolders: async ({ mailbox }) => {
              lookups.push(mailbox);
              return mailbox === "john@gmail.com"
                ? [{ userId: "user_john", email: "john@gmail.com" }]
                : [];
            },
          },
          "UserApi",
        ),
        licensing: createApiFixture<LicensingApi>(
          { getPlatformSsoLicence: async () => "licensed" },
          "LicensingApi",
        ),
        allowedDomains: [],
        adminEmails: [],
      }),
    });
  };
  const invite = (email: string) =>
    invitations().create({
      organizationId: "org_acme",
      invites: [{ email, role: "MEMBER" }],
      validation: "strict",
    });

  beforeEach(async () => {
    memory = MemoryOrganizationDatabase.create();
    written = [];
    lookups = [];
    repositories = memoryOrganizationRepositories({ memory });
    await repositories.membership(createApiFixture({}, "AuthzGrantsService")).createAndAssign({
      userId: "user_admin",
      orgId: "org_acme",
      orgName: "ACME",
      orgSlug: "acme",
      teamId: "team_acme",
      teamSlug: "engineering",
      pricingModel: "SEAT_EVENT",
    });
    memory.users.set("user_john", {
      id: "user_john",
      name: "John",
      email: "john@gmail.com",
      deactivatedAt: null,
    });
  });

  describe("when an admin invites a Gmail spelling of an existing account's mailbox", () => {
    /** @scenario "An invitation to a Gmail spelling is sent; the account is refused at sign-up after proof" */
    it("writes the invitation without looking the mailbox up", async () => {
      await invite("j.ohn@gmail.com");

      expect(written).toEqual(["j.ohn@gmail.com"]);
      expect(lookups).toEqual([]);
    });
  });
});
