/**
 * What auth's real door is built from when a suite asks its email check (ADR-220): the user,
 * organization, authz and notification modules the suite hands in, each real over memory. Peers
 * the check never asks refuse, so reaching past it fails loudly.
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { AuthzOverMemory } from "@langwatch/authz-process/testing";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { NotificationService } from "@langwatch/notification-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";

import type { ApiDoorPeers } from "../../api-door.service.ts";

const refuseEverything = () => Promise.reject(new Error("this check asks nothing of it"));

/** The one project a suite places in authz's scope graph, and the organization it lives in. */
export const DOOR_PROJECT = { id: "project_1", teamId: "team_1", organizationId: "org_acme" };

/** Places {@link DOOR_PROJECT} where authz's scope reads find it, as its tables would hold it. */
export function placeDoorProject({ placeProject }: Pick<AuthzOverMemory, "placeProject">): void {
  placeProject({
    projectId: DOOR_PROJECT.id,
    teamId: DOOR_PROJECT.teamId,
    organizationId: DOOR_PROJECT.organizationId,
  });
}

export function emailCheckDoorPeers({
  users,
  organizations,
  authz,
  notifications,
}: {
  users: UserApi;
  organizations: OrganizationApi;
  authz: AuthzApi;
  notifications: NotificationService;
}): ApiDoorPeers {
  return {
    sessions: { verifyBrowserSession: refuseEverything, resolveBrowserSession: refuseEverything },
    twoStep: { offersTwoStepVerification: () => false },
    identity: { getOrganizationMfaStanding: refuseEverything },
    apiKeys: {
      getOrgProjects: refuseEverything,
      findById: refuseEverything,
      findResolvedToken: refuseEverything,
      resolveOrganizationToken: refuseEverything,
      markUsed: () => {},
      recordLegacyKeyRefusal: async () => {},
    },
    featureFlags: createApiFixture<FeatureFlagApi>({}),
    cliProjects: { getCliAccessProject: refuseEverything },
    authz,
    organizations,
    users,
    mail: notifications,
    entitlements: { getActivePlan: refuseEverything },
    auditLog: { record: refuseEverything },
  };
}
