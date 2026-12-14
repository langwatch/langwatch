/**
 * Accepting an invitation is not a proof of the mailbox: the inviter holds the link too
 * (ADR-220 v2), so the invitee joins and their address stays as it was. Through
 * `OrganizationModule.create` over the memory registry.
 * @see modules/auth/specs/email-confirmation.feature
 */
import type { EntitlementApi, Plan } from "@langwatch/entitlement-contract";
import type { IdentityApi } from "@langwatch/identity-contract";
import type { OrganizationCaller } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryOrganizationDatabase } from "../../repositories/memory/memory.organization.database.ts";
import { TestAuthzApi } from "../../transport/__tests__/support/test-authz-api.ts";
import { OrganizationModule } from "../organization.app.ts";
import { organizationModuleSetup } from "./support/organization-module-setup.ts";

const ORGANIZATION_ID = "org-1";
const TEAM_ID = "team-1";
const ADMIN: OrganizationCaller = { id: "user-admin", name: "Ana", email: "ana@acme.test" };
const SAM: OrganizationCaller = { id: "user-sam", name: "Sam", email: "sam@acme.test" };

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

/** One organization whose administrator and invitee have both left their address unconfirmed. */
async function application() {
  const memory = MemoryOrganizationDatabase.create();
  for (const person of [ADMIN, SAM]) {
    memory.users.set(person.id, {
      id: person.id,
      name: person.name ?? person.id,
      email: person.email ?? null,
      deactivatedAt: null,
      emailVerified: false,
    });
  }
  const permissions = TestAuthzApi.create({
    people: [ADMIN, SAM].map(({ id, name, email }) => ({ id, name: name!, email: email! })),
  });
  permissions.findPermissionsBeyondCaller = async () => [];
  permissions.invalidateOrganization = async () => {};
  permissions.revokeBindingsWhere = async () => 0;
  const setup = organizationModuleSetup({
    memory,
    permissions,
    entitlement: createApiFixture<EntitlementApi>(
      { getActivePlan: async () => roomyPlan, requestBound: async () => 1_000 },
      "EntitlementApi",
    ),
    identity: createApiFixture<IdentityApi>(
      { verifiedEmailsOf: async () => ({ kind: "keep_legacy" }) },
      "IdentityApi",
    ),
  });
  await setup.repositories.membership(permissions).createAndAssign({
    userId: ADMIN.id,
    orgId: ORGANIZATION_ID,
    orgName: "ACME",
    orgSlug: "acme",
    teamId: TEAM_ID,
    teamSlug: "engineering",
    pricingModel: "SEAT_EVENT",
  });

  return { app: await OrganizationModule.create(setup), memory };
}

describe("given a person signed in to an account whose address is unconfirmed", () => {
  describe("when they accept an invitation mailed to that address", () => {
    /** @scenario "Accepting an invitation leaves an unconfirmed address unconfirmed" */
    it("joins them, leaves the address unconfirmed and the organization without a confirmed member", async () => {
      const { app, memory } = await application();
      const [{ invite }] = (await app.createInvitations(
        {
          organizationId: ORGANIZATION_ID,
          validation: "strict",
          invites: [
            { email: SAM.email!, role: "MEMBER", teams: [{ teamId: TEAM_ID, role: "MEMBER" }] },
          ],
        },
        ADMIN,
      )) as [Awaited<ReturnType<typeof app.createInvitations>>[number]];

      const accepted = await app.acceptInvitation(
        { inviteCode: invite.inviteCode, humanCheck: { token: undefined, callerAddress: null } },
        SAM,
      );

      expect({
        accepted: accepted.success,
        joined: (await app.organizationIdsForMember({ userId: SAM.id })).includes(ORGANIZATION_ID),
        addressConfirmed: memory.users.get(SAM.id)?.emailVerified,
        holdsConfirmedMember: await app.holdsConfirmedMember({ organizationId: ORGANIZATION_ID }),
      }).toEqual({
        accepted: true,
        joined: true,
        addressConfirmed: false,
        holdsConfirmedMember: false,
      });
    });
  });
});
