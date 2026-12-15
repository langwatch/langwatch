/**
 * The organization settings carry the baseline of each team the reader may write in, so the
 * page can show what a rule picked for any of them inherits.
 * Spec: modules/data-privacy/specs/organization-restricted-default.feature
 */
import type { AuthzApi, AuthzCanBatchByIdsInput } from "@langwatch/authz-contract";
import type { DataPrivacyPolicy } from "@langwatch/data-privacy-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import type { DataPrivacyDirectoryReader } from "../../app/data-privacy.app.ts";
import { DataPrivacyPermissionsService } from "../data-privacy-permissions.service.ts";
import { DataPrivacySnapshotService } from "../data-privacy-snapshot.service.ts";

type SnapshotPolicies = Parameters<typeof DataPrivacySnapshotService.create>[0]["policies"];

function rule(
  scopeType: DataPrivacyPolicy["scopeType"],
  scopeId: string,
  config: DataPrivacyPolicy["config"],
): DataPrivacyPolicy {
  return {
    id: `${scopeType}-${scopeId}`,
    organizationId: "acme",
    scopeType,
    scopeId,
    personalOnly: false,
    config,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
}

const RULES = [
  rule("ORGANIZATION", "acme", {
    categories: { input: { disposition: "restrict", audience: { admins: true } } },
  }),
  rule("TEAM", "support", { categories: { input: { disposition: "capture" } } }),
];

/** Alice manages acme, whose teams support and platform each hold one project. */
function organizationSnapshotAs({ managesOrganization }: { managesOrganization: boolean }) {
  const authz = createApiFixture<AuthzApi>({
    hasPermission: async () => managesOrganization,
    canBatchByIds: async (input: AuthzCanBatchByIdsInput) => ({
      teams: new Map(input.teams.map((team) => [team.teamId, managesOrganization])),
      projects: new Map(input.projects.map((project) => [project.projectId, managesOrganization])),
      organizationRole: null,
    }),
  });
  const directory = createApiFixture<DataPrivacyDirectoryReader>({
    findOrganizationDirectory: async () => ({
      organizationName: "Acme",
      departments: [],
      teams: [
        { id: "support", name: "Support" },
        { id: "platform", name: "Platform" },
      ],
      projects: [
        { id: "helpdesk", name: "Helpdesk", teamId: "support" },
        { id: "web-app", name: "Web app", teamId: "platform" },
      ],
      groups: [],
    }),
  });
  return DataPrivacySnapshotService.create({
    policies: createApiFixture<SnapshotPolicies>({ listOrganizationRules: async () => RULES }),
    directory,
    permissions: DataPrivacyPermissionsService.create({ authz }),
    apiKeys: { listAll: async () => [] },
    acceptance: { isAccepted: async () => false },
  }).getOrganizationSnapshot({ userId: "alice", organizationId: "acme" });
}

describe("given an organization rule restricting input and a capture grant-back on support", () => {
  describe("when its admin reads the organization's privacy settings", () => {
    /** @scenario "The organization settings carry the baseline of each team the reader may write in" */
    it("carries each team's own baseline", async () => {
      const snapshot = await organizationSnapshotAs({ managesOrganization: true });

      expect(Object.keys(snapshot.effectiveTeams).toSorted()).toEqual(["platform", "support"]);
      expect(snapshot.effectiveTeams.support?.categories.input.disposition).toBe("capture");
      expect(snapshot.effectiveTeams.platform?.categories.input).toMatchObject({
        disposition: "restrict",
        audience: { admins: true },
      });
      expect(snapshot.effective.categories.input.disposition).toBe("restrict");
    });
  });

  describe("when a reader who may write nowhere reads them", () => {
    /** @scenario "The organization settings carry the baseline of each team the reader may write in" */
    it("carries no team baseline", async () => {
      const snapshot = await organizationSnapshotAs({ managesOrganization: false });

      expect(snapshot.effectiveTeams).toEqual({});
    });
  });
});
