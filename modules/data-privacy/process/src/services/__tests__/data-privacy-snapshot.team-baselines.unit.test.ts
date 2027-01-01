/**
 * The organization settings carry the baseline of each team and project the reader may write
 * in, so the page can show what a rule picked for any of them inherits.
 * Spec: modules/data-privacy/specs/organization-restricted-default.feature
 */
import type { AuthzApi, AuthzCanBatchByIdsInput } from "@langwatch/authz-contract";
import type { DataPrivacyPolicy } from "@langwatch/data-privacy-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import type { DataPrivacyDirectoryReader } from "../../app/data-privacy.app.ts";
import type { OrganizationApiKeys } from "../../channels/data-privacy.channels.ts";
import { MemoryDataPrivacyProjectScopeRepository } from "../../repositories/memory/memory.data-privacy-project-scope.repository.ts";
import { DataPrivacyPermissionsService } from "../data-privacy-permissions.service.ts";
import { DataPrivacyProjectScopeService } from "../data-privacy-project-scope.service.ts";
import { DataPrivacySnapshotService } from "../data-privacy-snapshot.service.ts";
import type { PiiRedactionModelAcceptanceService } from "../pii-redaction-model-acceptance.service.ts";

type SnapshotPolicies = Parameters<typeof DataPrivacySnapshotService.create>[0]["policies"];

function rule(
  scopeType: DataPrivacyPolicy["scopeType"],
  scopeId: string,
  config: DataPrivacyPolicy["config"],
  personalOnly = false,
): DataPrivacyPolicy {
  return {
    id: `${scopeType}-${scopeId}-${personalOnly}`,
    organizationId: "acme",
    scopeType,
    scopeId,
    personalOnly,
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

/** Rules that reach a project only through its department or its being personal. */
const PLACEMENT_RULES = [
  ...RULES,
  rule("DEPARTMENT", "risk", { categories: { input: { disposition: "capture" } } }),
  rule("ORGANIZATION", "acme", { categories: { input: { disposition: "drop" } } }, true),
];

/** Where each project sits: web-app in department risk, scratch a personal project. */
const PLACEMENTS = MemoryDataPrivacyProjectScopeRepository.create({
  projects: [
    {
      projectId: "helpdesk",
      organizationId: "acme",
      teamId: "support",
      isPersonal: false,
      departmentId: null,
    },
    {
      projectId: "web-app",
      organizationId: "acme",
      teamId: "platform",
      isPersonal: false,
      departmentId: "risk",
    },
    {
      projectId: "scratch",
      organizationId: "acme",
      teamId: "platform",
      isPersonal: true,
      departmentId: null,
    },
  ],
});

/** Alice manages acme, whose teams support and platform hold helpdesk, web-app and scratch. */
function organizationSnapshotAs({
  managesOrganization,
  rules = RULES,
}: {
  managesOrganization: boolean;
  rules?: DataPrivacyPolicy[];
}) {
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
        { id: "support", name: "Support", archived: false },
        { id: "platform", name: "Platform", archived: false },
      ],
      projects: [
        { id: "helpdesk", name: "Helpdesk", teamId: "support", archived: false },
        { id: "web-app", name: "Web app", teamId: "platform", archived: false },
        { id: "scratch", name: "Scratch", teamId: "platform", archived: false },
      ],
      groups: [],
    }),
  });
  return DataPrivacySnapshotService.create({
    policies: createApiFixture<SnapshotPolicies>({ listOrganizationRules: async () => rules }),
    directory,
    scopes: DataPrivacyProjectScopeService.create({ repository: PLACEMENTS }),
    permissions: DataPrivacyPermissionsService.create({ authz }),
    apiKeys: createApiFixture<OrganizationApiKeys>({ listAll: async () => [] }),
    acceptance: createApiFixture<Pick<PiiRedactionModelAcceptanceService, "isAccepted">>({
      isAccepted: async () => false,
    }),
    financing: { describe: async () => ({ kind: "none" }) },
    namesRules: { listInUse: async () => [] },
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
      expect(snapshot.effectiveProjects).toEqual({});
    });
  });
});

describe("given rules that reach a project through its department or its being personal", () => {
  describe("when its admin reads the organization's privacy settings", () => {
    /** @scenario "The organization settings carry what a rule at each project inherits" */
    it("carries each project's own inherited baseline, not its team's", async () => {
      const snapshot = await organizationSnapshotAs({
        managesOrganization: true,
        rules: PLACEMENT_RULES,
      });

      expect(Object.keys(snapshot.effectiveProjects).toSorted()).toEqual([
        "helpdesk",
        "scratch",
        "web-app",
      ]);
      expect(snapshot.effectiveProjects["web-app"]?.categories.input.disposition).toBe("capture");
      expect(snapshot.effectiveProjects.scratch?.categories.input.disposition).toBe("drop");
      expect(snapshot.effectiveProjects.helpdesk?.categories.input.disposition).toBe("capture");
      expect(snapshot.effectiveTeams.platform?.categories.input.disposition).toBe("restrict");
    });
  });
});
