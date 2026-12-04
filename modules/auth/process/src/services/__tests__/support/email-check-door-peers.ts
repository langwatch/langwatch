/**
 * What auth's real door is built from when a suite asks its email check (ADR-219): the user and
 * organization modules the suite hands in, the installation's mail delivery, and a scope graph
 * holding one project. Every peer the check never asks refuses, so reaching past it fails loudly.
 */
import { AuthzScopeNotFoundError, type AuthzApi } from "@langwatch/authz-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";

import type { ApiDoorPeers } from "../../api-door.service.ts";

const refuseEverything = () => Promise.reject(new Error("this check asks nothing of it"));

/** The one project the scope graph holds, and the organization it lives in. */
export const DOOR_PROJECT = { id: "project_1", teamId: "team_1", organizationId: "org_acme" };

export function emailCheckDoorPeers({
  users,
  organizations,
  mailConfigured = true,
}: {
  users: UserApi;
  organizations: OrganizationApi;
  mailConfigured?: boolean;
}): ApiDoorPeers {
  const getScope: AuthzApi["getScope"] = async (ids) => {
    if (ids.projectId === DOOR_PROJECT.id) return { type: "project", ...DOOR_PROJECT };
    throw new AuthzScopeNotFoundError(ids);
  };

  return {
    sessions: { verifyBrowserSession: refuseEverything, resolveBrowserSession: refuseEverything },
    twoStep: { offersTwoStepVerification: () => false },
    identity: { getOrganizationMfaStanding: refuseEverything },
    apiKeys: {
      getOrgProjects: refuseEverything,
      findResolvedToken: refuseEverything,
      resolveOrganizationToken: refuseEverything,
      markUsed: () => {},
    },
    featureFlags: createApiFixture<FeatureFlagApi>({}),
    cliProjects: { getCliAccessProject: refuseEverything },
    authz: {
      hasApiKeyPermission: refuseEverything,
      hasProjectPermission: refuseEverything,
      getApiKeyProjectDecision: refuseEverything,
      listApiKeyBindings: refuseEverything,
      getDecision: refuseEverything,
      getProjectAnyDecision: refuseEverything,
      checkScopeLineage: async () => ({ kind: "consistent" }),
      getSessionVersion: refuseEverything,
      getScope,
      can: refuseEverything,
      authorize: refuseEverything,
      authorizeInternal: refuseEverything,
    },
    organizations,
    users,
    mail: {
      getMailDelivery: async () =>
        mailConfigured
          ? {
              provider: "smtp",
              smtpConfigured: true,
              smtpSendsCredentials: false,
              misconfigured: false,
            }
          : { smtpConfigured: false, smtpSendsCredentials: false, misconfigured: false },
    },
    entitlements: { getActivePlan: refuseEverything },
    auditLog: { record: refuseEverything },
  };
}
