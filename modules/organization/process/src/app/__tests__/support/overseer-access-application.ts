/**
 * Overseer access as `OrganizationModule.create` composes it over the memory registry: Acme, with
 * Ada as its admin, and LangWatch's own Slack recorded in memory.
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi, UserProfile } from "@langwatch/user-contract";

import type { MemorySignUpCardChannel } from "../../../channels/memory/memory.sign-up-card.channel.ts";
import { OrganizationModule } from "../../organization.app.ts";
import { organizationModuleSetup } from "./organization-module-setup.ts";

export const ORGANIZATION_ID = "org-acme";
export const ADA = { id: "user-ada", name: "Ada Admin", email: "ada@acme.example" };
export const BEA = { id: "user-bea", name: "Bea Admin", email: "bea@acme.example" };

const profileOf = (person: typeof ADA): UserProfile => ({
  ...person,
  emailVerified: true,
  image: null,
  pendingSsoSetup: false,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  lastLoginAt: null,
  deactivatedAt: null,
});

export async function overseerAccessApplication({
  isOn = false,
  hasStaffSlack = true,
  people = [ADA, BEA],
}: { isOn?: boolean; hasStaffSlack?: boolean; people?: readonly (typeof ADA)[] } = {}) {
  const access = { isOn };
  const setup = organizationModuleSetup({
    permissions: createApiFixture<AuthzApi>(
      { arePersonalProjectsOpen: async () => access.isOn, invalidateOrganization: async () => {} },
      "AuthzApi",
    ),
    users: createApiFixture<UserApi>(
      {
        findById: async ({ id }) => {
          const person = people.find((candidate) => candidate.id === id);
          return person ? profileOf(person) : null;
        },
      },
      "UserApi",
    ),
  });
  await setup.repositories.membership(setup.dependencies.permissions).createAndAssign({
    userId: ADA.id,
    orgId: ORGANIZATION_ID,
    orgName: "Acme",
    orgSlug: "acme",
    teamId: "team-acme",
    teamSlug: "engineering",
    pricingModel: "SEAT_EVENT",
  });
  const staffSlack = setup.channels.signUpCards as MemorySignUpCardChannel;
  const app = await OrganizationModule.create({
    ...setup,
    channels: { ...setup.channels, signUpCards: hasStaffSlack ? staffSlack : undefined },
  });
  const stored = () =>
    setup.repositories.overseerAccessRequests.find({ organizationId: ORGANIZATION_ID });
  return { app, access, staffSlack, stored };
}
