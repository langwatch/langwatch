/**
 * Invitations by their stored shape and their matching, through `OrganizationModule.create`
 * over the memory registry.
 * @see specs/identity/resilient-invitations.feature
 * @see modules/auth/specs/turnstile-invites.feature
 */
import type { EntitlementApi, Plan } from "@langwatch/entitlement-contract";
import type { IdentityApi, MatchableEmail } from "@langwatch/identity-contract";
import type { OrganizationCaller } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryHumanCheckChannel } from "../../channels/memory/memory.human-check.channel.ts";
import { TestAuthzApi } from "../../transport/__tests__/support/test-authz-api.ts";
import { OrganizationModule } from "../organization.app.ts";
import { organizationModuleSetup } from "./support/organization-module-setup.ts";

const ORGANIZATION_ID = "org-1";
const TEAM_ID = "team-1";
const ADMIN: OrganizationCaller = { id: "user-admin", email: "ana@acme.test" };

const roomyPlan: Plan = {
  planSource: "free",
  type: "free",
  name: "Free",
  free: true,
  maxMembers: 1_000_000,
  maxMembersLite: 1_000_000,
  maxMembersDeveloper: 0,
  maxMessagesPerMonth: 1_000_000,
  canPublish: true,
  prices: { USD: 0, EUR: 0 },
};

/** The proven addresses `identity` answers for a person, by user id. */
type ProvenAddresses = Record<string, MatchableEmail[]>;

/** Auth's human check as a deployment answers it, recording every ask. */
const humanCheck = (answer: "passes" | "fails" | "unavailable" = "passes") =>
  MemoryHumanCheckChannel.create({ answer });

const BROWSER_CHECK = { token: "XXXX.DUMMY.TOKEN.XXXX", callerAddress: "198.51.100.11" };

/**
 * The application over memory repositories holding one organization, its one team and its
 * administrator, in which `proven` is what identity vouches for per person.
 */
async function application({
  proven = {},
  check = humanCheck(),
}: { proven?: ProvenAddresses; check?: MemoryHumanCheckChannel } = {}) {
  const permissions = TestAuthzApi.create({
    people: [
      { id: ADMIN.id, name: "Ana", email: ADMIN.email! },
      { id: "user-sam", name: "Sam", email: "sam@home.test" },
    ],
  });
  permissions.findPermissionsBeyondCaller = async () => [];
  permissions.invalidateOrganization = async () => {};
  permissions.revokeBindingsWhere = async () => 0;
  const base = organizationModuleSetup({
    permissions,
    entitlement: createApiFixture<EntitlementApi>(
      { getActivePlan: async () => roomyPlan, requestBound: async () => 1_000 },
      "EntitlementApi",
    ),
    identity: createApiFixture<IdentityApi>(
      {
        verifiedEmailsOf: async ({ userId }) =>
          proven[userId] ? { kind: "resolved", emails: proven[userId] } : { kind: "keep_legacy" },
      },
      "IdentityApi",
    ),
  });
  const setup = { ...base, channels: { ...base.channels, humanCheck: check } };
  await setup.repositories.membership(permissions).createAndAssign({
    userId: ADMIN.id,
    orgId: ORGANIZATION_ID,
    orgName: "ACME",
    orgSlug: "acme",
    teamId: TEAM_ID,
    teamSlug: "engineering",
    pricingModel: "SEAT_EVENT",
  });
  const app = await OrganizationModule.create(setup);

  return { app, setup };
}

describe("given an administrator of an organization with one team", () => {
  describe("when a member is invited without naming a team", () => {
    /** @scenario "Organization-only member invitations persist without a team assignment" */
    it("keeps one pending organization invitation that carries no team", async () => {
      const { app } = await application();

      const created = await app.createInvitations(
        {
          organizationId: ORGANIZATION_ID,
          validation: "strict",
          invites: [{ email: "newbie@acme.test", role: "MEMBER" }],
        },
        ADMIN,
      );
      const listed = await app.listPendingInvitations({ organizationId: ORGANIZATION_ID });

      expect(created).toHaveLength(1);
      expect(listed).toHaveLength(1);
      expect(listed[0]).toMatchObject({ email: "newbie@acme.test", role: "MEMBER" });
      expect(listed[0]?.teamIds).toBe("");
    });
  });

  describe("when an external member is invited without naming a team", () => {
    /** @scenario "Teamless external invitations are refused" */
    it("creates no invitation", async () => {
      const { app } = await application();

      const created = await app.createInvitations(
        {
          organizationId: ORGANIZATION_ID,
          validation: "strict",
          invites: [{ email: "guest@partner.test", role: "EXTERNAL" }],
        },
        ADMIN,
      );
      const listed = await app.listPendingInvitations({ organizationId: ORGANIZATION_ID });

      expect(created).toEqual([]);
      expect(listed).toHaveLength(0);
    });
  });
});

describe("given somebody who holds more than one proven address", () => {
  const SAM = { id: "user-sam", name: "Sam", email: "sam@home.test" };
  const proven: ProvenAddresses = {
    [SAM.id]: [
      { identifierId: "idf_home", value: "sam@home.test", provider: "google" },
      { identifierId: "idf_work", value: "sam@acme.test", provider: "email" },
    ],
  };

  describe("when an invitation is sent to one of them and Sam signs in with the other", () => {
    /** @scenario "An invitation reaches the person, not the address" */
    it("matches Sam, and accepting joins Sam's own account to the organization", async () => {
      const { app } = await application({ proven });
      const [{ invite }] = (await app.createInvitations(
        {
          organizationId: ORGANIZATION_ID,
          validation: "strict",
          invites: [
            {
              email: "sam@acme.test",
              role: "MEMBER",
              teams: [{ teamId: TEAM_ID, role: "MEMBER" }],
            },
          ],
        },
        ADMIN,
      )) as [Awaited<ReturnType<typeof app.createInvitations>>[number]];

      const accepted = await app.acceptInvitation(
        { inviteCode: invite.inviteCode, humanCheck: BROWSER_CHECK },
        SAM,
      );

      expect(accepted.success).toBe(true);
      expect(await app.organizationIdsForMember({ userId: SAM.id })).toContain(ORGANIZATION_ID);
    });
  });

  describe("when the invitation is sent to an address nobody on that account has proven", () => {
    it("is refused as the wrong account and Sam joins nothing", async () => {
      const { app } = await application({ proven });
      const [{ invite }] = (await app.createInvitations(
        {
          organizationId: ORGANIZATION_ID,
          validation: "strict",
          invites: [
            {
              email: "other@acme.test",
              role: "MEMBER",
              teams: [{ teamId: TEAM_ID, role: "MEMBER" }],
            },
          ],
        },
        ADMIN,
      )) as [Awaited<ReturnType<typeof app.createInvitations>>[number]];

      await expect(
        app.acceptInvitation({ inviteCode: invite.inviteCode, humanCheck: BROWSER_CHECK }, SAM),
      ).rejects.toMatchObject({ code: "invite_wrong_account" });
      expect(await app.organizationIdsForMember({ userId: SAM.id })).not.toContain(ORGANIZATION_ID);
    });
  });
});

describe("given a deployment that asks a human check of invitations", () => {
  const SAM = { id: "user-sam", name: "Sam", email: "sam@home.test" };
  const proven: ProvenAddresses = {
    [SAM.id]: [{ identifierId: "idf_home", value: "sam@home.test", provider: "email" }],
  };
  const invitationForSam = {
    organizationId: ORGANIZATION_ID,
    validation: "strict" as const,
    invites: [
      {
        email: "sam@home.test",
        role: "MEMBER" as const,
        teams: [{ teamId: TEAM_ID, role: "MEMBER" as const }],
      },
    ],
  };

  /** An invitation waiting for Sam, sent with an organization key so it asks nothing. */
  async function pendingInvitation(answer: Parameters<typeof humanCheck>[0]) {
    const check = humanCheck(answer);
    const { app } = await application({ proven, check });
    const [created] = await app.createInvitations(invitationForSam, ADMIN);
    return { app, check, inviteCode: created!.invite.inviteCode };
  }

  describe("when Sam accepts with a token that passes", () => {
    /** @scenario "Accepting an invitation passes the human check first" */
    it("asks auth with the token and Sam's address, then joins Sam", async () => {
      const { app, check, inviteCode } = await pendingInvitation("passes");

      await expect(
        app.acceptInvitation({ inviteCode, humanCheck: BROWSER_CHECK }, SAM),
      ).resolves.toMatchObject({ success: true });

      expect(check.asked).toEqual([{ ...BROWSER_CHECK, purpose: "invite_acceptance" }]);
      expect(await app.organizationIdsForMember({ userId: SAM.id })).toContain(ORGANIZATION_ID);
    });
  });

  describe("when the human check refuses Sam's acceptance", () => {
    /** @scenario "Accepting an invitation without a passed human check joins nothing" */
    it("refuses by code, joins nothing and leaves the invitation pending", async () => {
      const { app, inviteCode } = await pendingInvitation("fails");

      await expect(
        app.acceptInvitation(
          { inviteCode, humanCheck: { token: undefined, callerAddress: null } },
          SAM,
        ),
      ).rejects.toMatchObject({ code: "auth_human_check_failed", httpStatus: 403 });

      expect(await app.organizationIdsForMember({ userId: SAM.id })).not.toContain(ORGANIZATION_ID);
      expect(await app.listPendingInvitations({ organizationId: ORGANIZATION_ID })).toHaveLength(1);
    });
  });

  describe("when Cloudflare cannot check Sam's acceptance", () => {
    /** @scenario "Accepting an invitation Cloudflare cannot check fails closed" */
    it("refuses as briefly unavailable and joins nothing", async () => {
      const { app, inviteCode } = await pendingInvitation("unavailable");

      await expect(
        app.acceptInvitation({ inviteCode, humanCheck: BROWSER_CHECK }, SAM),
      ).rejects.toMatchObject({ code: "auth_human_check_unavailable", httpStatus: 503 });

      expect(await app.organizationIdsForMember({ userId: SAM.id })).not.toContain(ORGANIZATION_ID);
    });
  });

  describe("when an administrator sends invitations from the browser with a token that passes", () => {
    /** @scenario "Sending invitations from the browser passes the human check first" */
    it("asks auth for invitation sending, then creates them", async () => {
      const check = humanCheck("passes");
      const { app } = await application({ proven, check });

      const created = await app.createInvitations(
        { ...invitationForSam, validation: "lenient", humanCheck: BROWSER_CHECK },
        ADMIN,
      );

      expect(created).toHaveLength(1);
      expect(check.asked).toEqual([{ ...BROWSER_CHECK, purpose: "invite_sending" }]);
    });
  });

  describe("when the human check refuses an administrator's invitations", () => {
    /** @scenario "Sending invitations without a passed human check creates nothing" */
    it("refuses by code and creates nothing", async () => {
      const { app } = await application({ proven, check: humanCheck("fails") });

      await expect(
        app.createInvitations(
          { ...invitationForSam, validation: "lenient", humanCheck: BROWSER_CHECK },
          ADMIN,
        ),
      ).rejects.toMatchObject({ code: "auth_human_check_failed" });

      expect(await app.listPendingInvitations({ organizationId: ORGANIZATION_ID })).toEqual([]);
    });
  });

  describe("when invitations arrive without a browser's check", () => {
    /** @scenario "Invitations sent with an organization key are not asked for a human check" */
    it("creates them without asking auth", async () => {
      const check = humanCheck("fails");
      const { app } = await application({ proven, check });

      await expect(app.createInvitations(invitationForSam, ADMIN)).resolves.toHaveLength(1);

      expect(check.asked).toEqual([]);
    });
  });
});
