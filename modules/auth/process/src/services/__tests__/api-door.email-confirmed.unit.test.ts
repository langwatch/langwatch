/**
 * auth answers the door's email check (ADR-210): a person by their own confirmed address, an
 * ownerless key by its project's organization (else its own), and nobody is refused where no
 * email is set up.
 * @see packages/api/specs/email-confirmed-door.feature
 */
import { AuthzScopeNotFoundError, type AuthzApi } from "@langwatch/authz-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserProfile } from "@langwatch/user-contract";
import { describe, expect, it, vi } from "vitest";

import { ApiDoorService, type ApiDoorPeers } from "../api-door.service.ts";

const refuseEverything = () => Promise.reject(new Error("this check asks nothing of it"));

const PROFILE: UserProfile = {
  id: "sam",
  name: "Sam",
  email: "sam@acme.test",
  emailVerified: false,
  image: null,
  pendingSsoSetup: false,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  lastLoginAt: null,
  deactivatedAt: null,
};

function door({
  confirmed = false,
  mailConfigured = true,
  organizationHoldsConfirmed = false,
}: {
  confirmed?: boolean;
  mailConfigured?: boolean;
  organizationHoldsConfirmed?: boolean;
}) {
  const findById = vi.fn(async ({ id }: { id: string }) => ({
    ...PROFILE,
    id,
    emailVerified: confirmed,
  }));
  const holdsConfirmedMember = vi.fn(async () => organizationHoldsConfirmed);
  const getScope: AuthzApi["getScope"] = async (ids) => {
    if (ids.projectId === "project_1") {
      return { type: "project", id: "project_1", teamId: "team_1", organizationId: "org_acme" };
    }
    throw new AuthzScopeNotFoundError(ids);
  };
  const peers: ApiDoorPeers = {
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
      checkScopeLineage: refuseEverything,
      getSessionVersion: refuseEverything,
      getScope,
      can: refuseEverything,
      authorize: refuseEverything,
      authorizeInternal: refuseEverything,
    },
    organizations: {
      getSettings: refuseEverything,
      getOrganizationIdByTeamId: refuseEverything,
      findPersonalTeamOwners: refuseEverything,
      holdsConfirmedMember,
    },
    users: { findById },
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
  const { authz } = ApiDoorService.create(peers).door();

  const check = ({
    userId,
    projectId,
    organizationId = null,
  }: {
    userId: string | null;
    projectId: string | null;
    organizationId?: string | null;
  }) => authz.assertEmailConfirmed({ userId, projectId, organizationId });

  return { check, findById, holdsConfirmedMember };
}

/** The refusal's code, or null when the check let the caller pass. */
async function refusalOf(answer: Promise<void>): Promise<string | null> {
  return answer.then(
    () => null,
    (error: unknown) => (error as { code?: string }).code ?? "unhandled",
  );
}

describe("given an installation that sends email", () => {
  describe("when a person whose address is confirmed is checked", () => {
    it("lets them pass, having read that person", async () => {
      const { check, findById } = door({ confirmed: true });

      expect(await refusalOf(check({ userId: "sam", projectId: "project_1" }))).toBeNull();
      expect(findById).toHaveBeenCalledWith({ id: "sam" });
    });
  });

  describe("when a person whose address is unconfirmed is checked", () => {
    it("refuses them with email_confirmation_required, whatever their organization holds", async () => {
      const { check, holdsConfirmedMember } = door({ organizationHoldsConfirmed: true });

      expect(await refusalOf(check({ userId: "sam", projectId: "project_1" }))).toBe(
        "email_confirmation_required",
      );
      expect(holdsConfirmedMember).not.toHaveBeenCalled();
    });
  });

  describe("when an ownerless key is checked at its project", () => {
    it("asks the project's organization and follows its answer", async () => {
      const holding = door({ organizationHoldsConfirmed: true });
      const empty = door({ organizationHoldsConfirmed: false });

      const answers = {
        holding: await refusalOf(holding.check({ userId: null, projectId: "project_1" })),
        empty: await refusalOf(empty.check({ userId: null, projectId: "project_1" })),
      };

      expect(answers).toEqual({ holding: null, empty: "email_confirmation_required" });
      expect(holding.holdsConfirmedMember).toHaveBeenCalledWith({ organizationId: "org_acme" });
    });

    it("refuses a key naming nothing it is known by, or an unknown project", async () => {
      const { check, holdsConfirmedMember } = door({ organizationHoldsConfirmed: true });

      const answers = [
        await refusalOf(check({ userId: null, projectId: null, organizationId: null })),
        await refusalOf(check({ userId: null, projectId: "project_gone" })),
      ];

      expect(answers).toEqual(["email_confirmation_required", "email_confirmation_required"]);
      expect(holdsConfirmedMember).not.toHaveBeenCalled();
    });
  });

  describe("when an ownerless key that names no project is checked at its organization", () => {
    /** @scenario "An ownerless organization key is judged by its organization" */
    it("asks that organization and follows its answer", async () => {
      const holding = door({ organizationHoldsConfirmed: true });
      const empty = door({ organizationHoldsConfirmed: false });
      const orgKey = { userId: null, projectId: null, organizationId: "org_acme" };

      const answers = {
        holding: await refusalOf(holding.check(orgKey)),
        empty: await refusalOf(empty.check(orgKey)),
      };

      expect(answers).toEqual({ holding: null, empty: "email_confirmation_required" });
      expect(holding.holdsConfirmedMember).toHaveBeenCalledWith({ organizationId: "org_acme" });
    });
  });
});

describe("given an installation with no way to send email", () => {
  describe("when a person whose address is unconfirmed is checked", () => {
    /** @scenario "An installation with no email configured refuses nobody for an unconfirmed address" */
    it("lets the person and an ownerless key pass", async () => {
      const { check } = door({ mailConfigured: false });

      const answers = [
        await refusalOf(check({ userId: "sam", projectId: "project_1" })),
        await refusalOf(check({ userId: null, projectId: null })),
      ];

      expect(answers).toEqual([null, null]);
    });

    /** @scenario "An installation with no email configured refuses nobody for an unconfirmed address" */
    it("does not look the person or the organization up at all", async () => {
      const { check, findById, holdsConfirmedMember } = door({ mailConfigured: false });

      await check({ userId: "sam", projectId: "project_1" });
      await check({ userId: null, projectId: "project_1" });

      expect([findById.mock.calls.length, holdsConfirmedMember.mock.calls.length]).toEqual([0, 0]);
    });
  });
});
