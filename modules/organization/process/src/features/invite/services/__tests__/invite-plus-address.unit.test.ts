/**
 * @vitest-environment node
 * An invitation would create an account the sign-up rule refuses, so a plus address off the
 * allowlist is refused when invited, on both invitation branches, by its domain alone.
 * @see modules/organization/specs/plus-address-domains.feature
 */
import type { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";
import { beforeEach, describe, expect, it } from "vitest";

import { MemoryOrganizationDatabase } from "../../../../repositories/memory/memory.organization.database.ts";
import { memoryOrganizationRepositories } from "../../../../repositories/memory/memory.organization.repositories.ts";
import { MemoryPlusAddressDomainRepository } from "../../../../repositories/memory/memory.plus-address-domain.repository.ts";
import type { OrganizationInviteRepository } from "../../../../repositories/organization-invite.repository.ts";
import type { OrganizationUserDirectoryRepository } from "../../../../repositories/organization-user-directory.repository.ts";
import { PlusAddressPolicyService } from "../../../../services/plus-address-policy.service.ts";
import type { InviteSendThrottleService } from "../invite-send-throttle.service.ts";
import type { InviteService } from "../invite.service.ts";
import { OrganizationInvitationsService } from "../organization-invitations.service.ts";

/** The error a promise rejected with, or null when it resolved. */
async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => null,
    (error: unknown) => error,
  );
}

describe("OrganizationInvitationsService plus addresses", () => {
  let allowlist: MemoryPlusAddressDomainRepository;
  let accounts: Map<string, string>;
  let written: { invites: string[]; paymentPending: string[] };
  let repositories: ReturnType<typeof memoryOrganizationRepositories>;

  const invitations = () =>
    OrganizationInvitationsService.create({
      invites: createApiFixture<InviteService>(
        {
          createInvites: async ({ invites }) => {
            written.invites.push(...invites.map(({ email }) => email));
            const organizationId = "org_acme";
            const organization = await repositories.invite.getOrganizationWithMembers({
              organizationId,
            });
            return { organization, invites: [] };
          },
          createPaymentPendingInvites: async ({ invites }) => {
            written.paymentPending.push(...invites.map(({ email }) => email));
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
      userDirectory: createApiFixture<OrganizationUserDirectoryRepository>(
        { findUserIdByEmail: async ({ email }) => accounts.get(email) ?? null },
        "OrganizationUserDirectoryRepository",
      ),
      notices: createApiFixture({}, "SeatLimitNoticeService"),
      plusAddresses: PlusAddressPolicyService.create({
        allowlist,
        accounts: createApiFixture<UserApi>({}, "UserApi"),
        licensing: createApiFixture<LicensingApi>(
          { getPlatformSsoLicence: async () => "licensed" },
          "LicensingApi",
        ),
        allowedDomains: [],
        adminEmails: [],
      }),
    });
  const invite = (email: string) =>
    invitations().create({
      organizationId: "org_acme",
      invites: [{ email, role: "MEMBER" }],
      validation: "strict",
    });

  beforeEach(() => {
    allowlist = MemoryPlusAddressDomainRepository.create();
    accounts = new Map();
    written = { invites: [], paymentPending: [] };
    repositories = memoryOrganizationRepositories({ memory: MemoryOrganizationDatabase.create() });
    return repositories
      .membership(createApiFixture({}, "AuthzGrantsService"))
      .createAndAssign({
        userId: "user_admin",
        orgId: "org_acme",
        orgName: "ACME",
        orgSlug: "acme",
        teamId: "team_acme",
        teamSlug: "engineering",
        pricingModel: "SEAT_EVENT",
      })
      .then(() => undefined);
  });

  describe("when an admin invites a plus address off the allowlist", () => {
    /** @scenario "An invitation to a plus address off the allowlist is refused when sent" */
    it("refuses it naming the domain and writes no invitation", async () => {
      const failure = await failureOf(invite("kim+2@mailbox.example"));

      expect(failure).toMatchObject({
        code: "invite_plus_address_refused",
        meta: { domain: "mailbox.example" },
      });
      expect(written.invites).toEqual([]);
    });
  });

  describe("when an admin buys a seat for a plus address off the allowlist", () => {
    /** @scenario "A paid-seat invitation to a plus address off the allowlist is refused" */
    it("refuses it and writes no payment-pending invitation", async () => {
      const failure = await failureOf(
        invitations().createPaymentPending({
          organizationId: "org_acme",
          subscriptionId: "sub_1",
          invites: [
            { email: "lee@acme.example", role: "MEMBER", teamIds: "" },
            { email: "kim+2@mailbox.example", role: "MEMBER", teamIds: "" },
          ],
        }),
      );

      expect(failure).toMatchObject({ code: "invite_plus_address_refused" });
      expect(written.paymentPending).toEqual([]);
    });
  });

  describe("when the plus address is on an allowlisted domain", () => {
    /** @scenario "An invitation to an allowlisted plus address is sent" */
    it("writes the invitation", async () => {
      await allowlist.createAll({
        rows: [
          {
            id: "plus_acme",
            domain: "acme-labs.example",
            reason: null,
            allowedById: "user_ops",
            via: "ops",
            staffAccessRequestId: null,
            createdAt: nowInstant(),
          },
        ],
      });

      await invite("kim+2@acme-labs.example");

      expect(written.invites).toEqual(["kim+2@acme-labs.example"]);
    });
  });

  describe("when the plus address off the allowlist already has an account", () => {
    /** @scenario "An invitation to a plus address off the allowlist is refused even when it has an account" */
    it("refuses it as it refuses an address with no account, by the domain alone", async () => {
      accounts.set("kim+2@mailbox.example", "user_kim");

      const held = await failureOf(invite("Kim+2@Mailbox.example"));
      const free = await failureOf(invite("lee+2@mailbox.example"));

      expect(held).toMatchObject({
        code: "invite_plus_address_refused",
        meta: { domain: "mailbox.example" },
      });
      expect(free).toMatchObject({
        code: "invite_plus_address_refused",
        meta: { domain: "mailbox.example" },
      });
      expect(written.invites).toEqual([]);
    });
  });
});
