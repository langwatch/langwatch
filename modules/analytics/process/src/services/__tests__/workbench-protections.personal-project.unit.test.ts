/** @vitest-environment node */

/**
 * What an overseer reads through LangWatchQL inside somebody else's personal project, decided by
 * the real permission engine.
 * @see specs/ai-gateway/governance/personal-project-readers.feature
 */
import { AuthzEngine, type CollectedGrants } from "@langwatch/authz-contract";
import {
  type DataPrivacyApi,
  EMPTY_AUDIENCE,
  PLATFORM_DEFAULT_DATA_PRIVACY,
} from "@langwatch/data-privacy-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { WorkbenchProtectionsService } from "../workbench-protections.service.ts";
import { authzGranting, PROJECT_SCOPE } from "./lwql-catalogue-access.fixture.ts";

const engine = new AuthzEngine();

const ADAM = "user-adam";
const OLIVE = "user-olive";

/** Adam is an organization admin; Olive is a member with the Admin role on the project's team. */
const GRANTS = {
  [ADAM]: {
    organizationRole: "ADMIN",
    bindings: [
      { roleKey: "admin", scopeType: "ORGANIZATION", scopeId: PROJECT_SCOPE.organizationId },
    ],
  },
  [OLIVE]: {
    organizationRole: "MEMBER",
    bindings: [{ roleKey: "admin", scopeType: "TEAM", scopeId: PROJECT_SCOPE.teamId }],
  },
} satisfies Record<string, Pick<CollectedGrants, "organizationRole" | "bindings">>;

/** What `userId` sees with input shown to Admins only and overseer access on. */
function protectionsFor({
  userId,
  personalOwnerId,
}: {
  userId: keyof typeof GRANTS;
  /** Null for a shared project. */
  personalOwnerId: string | null;
}) {
  const keyGrants: CollectedGrants = {
    ...GRANTS[userId],
    principal: { type: "user", id: userId },
    organizationId: PROJECT_SCOPE.organizationId,
    isOrgMember: true,
    membershipDisabled: false,
    customRolePermissions: new Map(),
  };
  const { authz } = authzGranting({
    grants: ({ permission }) =>
      engine.decideWithCeiling({
        keyGrants,
        ownerGrants: null,
        permission,
        scope: PROJECT_SCOPE,
        personalProject:
          personalOwnerId === null ? null : { ownerUserId: personalOwnerId, isOpen: true },
      }).allowed,
  });
  return WorkbenchProtectionsService.create({
    authz,
    dataPrivacy: createApiFixture<DataPrivacyApi>({
      getResolvedForProject: async () => ({
        ...PLATFORM_DEFAULT_DATA_PRIVACY,
        categories: {
          ...PLATFORM_DEFAULT_DATA_PRIVACY.categories,
          input: { disposition: "restrict", audience: { ...EMPTY_AUDIENCE, admins: true } },
        },
      }),
    }),
    projects: createApiFixture<ProjectApi>({}),
  }).resolveMemberProtections({ userId, projectId: PROJECT_SCOPE.id });
}

describe("given input restricted to admins and overseer access on", () => {
  describe("when an organization admin queries", () => {
    /** @scenario "PP62 In somebody else's personal project an overseer reads as a Viewer" */
    it("hides the input in somebody else's personal project and keeps the output", async () => {
      const protections = await protectionsFor({ userId: ADAM, personalOwnerId: OLIVE });

      expect(protections.canSeeCapturedInput).toBe(false);
      expect(protections.canSeeCapturedOutput).toBe(true);
    });

    /** @scenario "PP62 In somebody else's personal project an overseer reads as a Viewer" */
    it("shows the input in a shared project", async () => {
      const protections = await protectionsFor({ userId: ADAM, personalOwnerId: null });

      expect(protections.canSeeCapturedInput).toBe(true);
    });
  });

  describe("when the owner queries their own personal project", () => {
    /** @scenario "PP62 In somebody else's personal project an overseer reads as a Viewer" */
    it("shows the input by the owner's admin role on it", async () => {
      const protections = await protectionsFor({ userId: OLIVE, personalOwnerId: OLIVE });

      expect(protections.canSeeCapturedInput).toBe(true);
    });
  });
});
