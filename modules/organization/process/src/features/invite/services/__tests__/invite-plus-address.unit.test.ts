/**
 * @vitest-environment node
 * An invitation never tells whether an inbox has an account: a plus address on a taken inbox is
 * invited like any address, and the sign-up doors refuse the account after proof.
 * @see specs/auth/sign-up-one-account-per-inbox.feature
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

describe("OrganizationInvitationsService plus addresses", () => {
  let memory: MemoryOrganizationDatabase;
  let repositories: ReturnType<typeof memoryOrganizationRepositories>;
  let written: string[];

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
    });
  };
  const rule = () =>
    PlusAddressPolicyService.create({
      allowlist: MemoryPlusAddressDomainRepository.create(),
      accounts: createApiFixture<UserApi>(
        {
          findInboxHolders: async ({ inbox }) =>
            inbox === "kim@mailbox.example"
              ? [{ userId: "user_kim", email: "kim@mailbox.example" }]
              : [],
        },
        "UserApi",
      ),
      isSaas: true,
      restrictEmailAliases: false,
      licensing: createApiFixture<LicensingApi>({}, "LicensingApi"),
      allowedDomains: [],
      adminEmails: [],
    });
  const invite = (email: string) =>
    invitations().create({
      organizationId: "org_acme",
      invites: [{ email, role: "MEMBER" }],
      validation: "strict",
    });

  beforeEach(async () => {
    memory = MemoryOrganizationDatabase.create();
    written = [];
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
    memory.users.set("user_kim", {
      id: "user_kim",
      name: "Kim",
      email: "kim@mailbox.example",
      deactivatedAt: null,
    });
  });

  describe("when an admin invites a plus address on an inbox an account holds", () => {
    /** @scenario "An invitation to a plus address is sent without looking the inbox up" */
    it("writes the invitation, and the sign-up rule refuses the account later", async () => {
      await invite("kim+2@mailbox.example");

      expect(written).toEqual(["kim+2@mailbox.example"]);
      await expect(rule().check({ email: "kim+2@mailbox.example" })).resolves.toMatchObject({
        allowed: false,
        reason: "inbox_taken",
      });
    });
  });
});
