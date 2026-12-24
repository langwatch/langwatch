/**
 * The real organization module over its memory repositories, for a peer's suite. Identity answers
 * that nobody is testing a connection; every other peer a suite does not name throws by name.
 * `seatMember` seats a person with the address flag user's table holds, as the joins read it.
 */
import type { IdentityApi, SsoTestArrivalApi } from "@langwatch/identity-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";

import {
  organizationModuleSetup,
  type OrganizationModuleSetup,
} from "../../app/__tests__/support/organization-module-setup.ts";
import { OrganizationModule } from "../../app/organization.app.ts";
import { MemoryOrganizationDatabase } from "../../repositories/memory/memory.organization.database.ts";
import type { OrganizationLifecycleSenders } from "../../services/organization-lifecycle-notice.service.ts";

/** Nobody is signed in through a connection under test, so founding an organization is open. */
const noTestArrivals = createApiFixture<IdentityApi>(
  {
    ssoTestArrival: () =>
      createApiFixture<SsoTestArrivalApi>({ standingFor: async () => ({ testing: false }) }),
  },
  "IdentityApi",
);

const accepted = { send: async () => undefined, sendBatch: async () => undefined };

/** Every lifecycle fact accepted and dropped: a peer's suite reads the organization's rows. */
const acceptingLifecycle: OrganizationLifecycleSenders = {
  recordCreated: accepted,
  recordSignedUp: accepted,
  recordMembersInvited: accepted,
  recordInviteAccepted: accepted,
  recordIntegrationMethodChosen: accepted,
  recordPersonalWorkspaceProvisioned: accepted,
  recordPersonalTeamCreated: accepted,
  recordPersonalWorkspaceArchived: accepted,
  recordPersonalWorkspaceRevived: accepted,
  recordPersonalWorkspaceFeaturesChanged: accepted,
  recordPresenceSettingChanged: accepted,
  recordTraceSharingDisabled: accepted,
  recordDocsPlaygroundSessionsDisabled: accepted,
  recordMemberDisabled: accepted,
  recordMemberEnabled: accepted,
  recordMemberRemoved: accepted,
  recordMemberDepartmentChanged: accepted,
  recordMemberRoleChanged: accepted,
  recordMemberAdmitted: accepted,
};

export type OrganizationsOverMemory = {
  organizations: OrganizationApi;
  /** Seats a person as an enabled member, their address confirmed or not as user holds it. */
  seatMember: (input: {
    organizationId: string;
    user: { id: string; email: string; emailVerified: boolean };
  }) => void;
};

/** `OrganizationApi` as the organization module answers it, over empty memory repositories. */
export async function organizationsOverMemory(
  peers: Partial<OrganizationModuleSetup["dependencies"]> = {},
): Promise<OrganizationsOverMemory> {
  const memory = MemoryOrganizationDatabase.create();
  const organizations = await OrganizationModule.create(
    organizationModuleSetup({ identity: noTestArrivals, ...peers, memory }),
  );
  organizations.connectLifecycle(acceptingLifecycle);

  return {
    organizations,
    seatMember: ({ organizationId, user }) => {
      const at = nowInstant();
      memory.users.set(user.id, { ...user, name: null, deactivatedAt: null });
      memory.organizationUsers.push({
        userId: user.id,
        organizationId,
        role: "MEMBER",
        disabledAt: null,
        createdAt: at,
        updatedAt: at,
      });
    },
  };
}
