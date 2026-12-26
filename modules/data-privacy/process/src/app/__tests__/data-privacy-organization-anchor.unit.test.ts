/**
 * The settings read and rule writes anchored to the organization itself, which work before the
 * organization has any project.
 * Spec: modules/data-privacy/specs/organization-restricted-default.feature
 */
import type { AuthzApi, AuthzCanBatchByIdsInput } from "@langwatch/authz-contract";
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryDataPrivacyDirectoryRepository } from "../../repositories/memory/memory.data-privacy-directory.repository.ts";
import { MemoryDataPrivacyProjectScopeRepository } from "../../repositories/memory/memory.data-privacy-project-scope.repository.ts";
import {
  createDataPrivacyTestApp,
  dataPrivacyTestGraph,
  dataPrivacyTestPlacement,
} from "./data-privacy.fixture.ts";

const { organizationId, projectId } = dataPrivacyTestGraph;
const ALICE = "user-alice";
const RIVAL_TEAM = "rival-team";
const MISSING_TEAM = "missing-team";

const RESTRICT_INPUT_TO_ADMINS = {
  categories: { input: { disposition: "restrict" as const, audience: { admins: true } } },
};

/** Alice manages the organization, which has no project in its directory or placements. */
async function organizationWithNoProject({
  projectScopes = MemoryDataPrivacyProjectScopeRepository.create({ projects: [] }),
}: { projectScopes?: MemoryDataPrivacyProjectScopeRepository } = {}): Promise<DataPrivacyApi> {
  const authz = createApiFixture<AuthzApi>({
    hasPermission: async () => true,
    canBatchByIds: async (input: AuthzCanBatchByIdsInput) => ({
      teams: new Map(input.teams.map((team) => [team.teamId, true])),
      projects: new Map(input.projects.map((project) => [project.projectId, true])),
      organizationRole: null,
    }),
  });
  return createDataPrivacyTestApp({
    directory: MemoryDataPrivacyDirectoryRepository.create({
      directory: {
        organizationName: "Acme",
        departments: [],
        teams: [],
        projects: [],
        groups: [],
      },
      scopeOrganizationId: organizationId,
      scopeOrganizations: { [RIVAL_TEAM]: "organization-rival", [MISSING_TEAM]: null },
    }),
    dependencies: {
      permissions: authz,
      featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => false }),
      entitlements: createApiFixture<EntitlementApi>(),
    },
    projectScopes,
  });
}

describe("given an organization with no project yet", () => {
  describe("when its admin reads the organization's privacy settings", () => {
    /** @scenario "An organization admin opens the settings for an organization with no project yet" */
    it("offers the organization as a scope and shows the organization baseline", async () => {
      const app = await organizationWithNoProject();
      await app.setOrganizationScopeRule({
        organizationId,
        scope: { scopeType: "ORGANIZATION", scopeId: organizationId },
        personalOnly: false,
        config: RESTRICT_INPUT_TO_ADMINS,
        userId: ALICE,
      });

      const snapshot = await app.getOrganizationSnapshot({ organizationId, userId: ALICE });

      expect(snapshot.projectId).toBeNull();
      expect(snapshot.available.organization).toEqual({ id: organizationId, name: "Acme" });
      expect(snapshot.rules).toEqual([
        expect.objectContaining({ scopeType: "ORGANIZATION", scopeId: organizationId }),
      ]);
      expect(snapshot.effective).toEqual(snapshot.effectiveOrganization);
      expect(snapshot.effective.categories.input.disposition).toBe("restrict");
    });
  });

  describe("when its admin saves an organization rule", () => {
    /** @scenario "An organization admin writes the organization rule before any project exists" */
    it("stores it at the organization and applies it to a project created later", async () => {
      const projectScopes = MemoryDataPrivacyProjectScopeRepository.create({ projects: [] });
      const app = await organizationWithNoProject({ projectScopes });

      const stored = await app.setOrganizationScopeRule({
        organizationId,
        scope: { scopeType: "ORGANIZATION", scopeId: organizationId },
        personalOnly: false,
        config: RESTRICT_INPUT_TO_ADMINS,
        userId: ALICE,
      });

      expect(stored).toMatchObject({ scopeType: "ORGANIZATION", scopeId: organizationId });
      await expect(app.getResolvedForProject({ projectId })).rejects.toMatchObject({
        code: "project_not_found",
      });
      projectScopes.place(dataPrivacyTestPlacement());
      const later = await app.getResolvedForProject({ projectId });
      expect(later.categories.input).toMatchObject({
        disposition: "restrict",
        audience: { admins: true, allMembers: false },
      });
    });
  });

  describe("when a rule is aimed at another organization's team", () => {
    /** @scenario "An organization-anchored write aimed at another organization's scope is refused" */
    it("refuses it as outside the organization and stores nothing", async () => {
      const app = await organizationWithNoProject();

      await expect(
        app.setOrganizationScopeRule({
          organizationId,
          scope: { scopeType: "TEAM", scopeId: RIVAL_TEAM },
          personalOnly: false,
          config: RESTRICT_INPUT_TO_ADMINS,
          userId: ALICE,
        }),
      ).rejects.toMatchObject({ code: "data_privacy_scope_outside_organization" });
      await expect(app.listOrganizationRules({ organizationId })).resolves.toEqual([]);
      await expect(
        app.listOrganizationRules({ organizationId: "organization-rival" }),
      ).resolves.toEqual([]);
    });
  });

  describe("when a rule is aimed at a team that does not exist", () => {
    /** @scenario "An organization-anchored write aimed at a scope that does not exist is refused" */
    it("refuses it as a missing scope", async () => {
      const app = await organizationWithNoProject();

      await expect(
        app.setOrganizationScopeRule({
          organizationId,
          scope: { scopeType: "TEAM", scopeId: MISSING_TEAM },
          personalOnly: false,
          config: RESTRICT_INPUT_TO_ADMINS,
          userId: ALICE,
        }),
      ).rejects.toMatchObject({ code: "data_privacy_scope_target_not_found", httpStatus: 404 });
    });
  });
});
