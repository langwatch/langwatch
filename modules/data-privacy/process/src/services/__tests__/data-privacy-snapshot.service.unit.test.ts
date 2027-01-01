/**
 * Which rules the settings page lists, and which scopes it offers, for each built-in role.
 * Spec: specs/data-privacy/policy-configuration.feature
 */
import {
  builtinRoleGrants,
  type AuthzApi,
  type AuthzCanBatchByIdsInput,
} from "@langwatch/authz-contract";
import {
  dataPrivacySnapshotSchema,
  PLATFORM_DEFAULT_DATA_PRIVACY,
  resolveDataPrivacy,
  type DataPrivacyPolicy,
} from "@langwatch/data-privacy-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import type { DataPrivacyDirectoryReader } from "../../app/data-privacy.app.ts";
import { MemoryDataPrivacyProjectScopeRepository } from "../../repositories/memory/memory.data-privacy-project-scope.repository.ts";
import { DataPrivacyPermissionsService } from "../data-privacy-permissions.service.ts";
import { DataPrivacyProjectScopeService } from "../data-privacy-project-scope.service.ts";
import { DataPrivacySnapshotService } from "../data-privacy-snapshot.service.ts";
import { PiiNamesRuleCountService } from "../pii-names-rule-count.service.ts";

/** The policy reads the snapshot stands on, as `create` names them. */
type SnapshotPolicies = Parameters<typeof DataPrivacySnapshotService.create>[0]["policies"];

const directory = createApiFixture<DataPrivacyDirectoryReader>(
  {
    findProjectLineage: async () => ({
      projectId: "web-app",
      name: "Web app",
      teamId: "team-1",
      organizationId: "org-1",
      organizationName: "Org",
    }),
    findOrganizationDirectory: async () => ({
      departments: [],
      teams: [
        { id: "team-1", name: "Platform", archived: false },
        { id: "team-old", name: "Old", archived: true },
      ],
      projects: [{ id: "web-app", name: "Web app", teamId: "team-1", archived: false }],
      groups: [],
    }),
  },
  "snapshot directory",
);

const adminsOnlyProjectRule: DataPrivacyPolicy = {
  id: "rule-1",
  organizationId: "org-1",
  scopeType: "PROJECT",
  scopeId: "web-app",
  personalOnly: false,
  config: { categories: { input: { disposition: "restrict", audience: { admins: true } } } },
  createdAt: new Date(0),
  updatedAt: new Date(0),
};

const effective = resolveDataPrivacy({
  rows: [adminsOnlyProjectRule],
  facts: {
    organizationId: "org-1",
    teamId: "team-1",
    projectId: "web-app",
    departmentId: null,
    isPersonal: false,
  },
});

/** The snapshot as a holder of one built-in role on the team and project sees it. */
function snapshotAs(role: "admin" | "member", rule = adminsOnlyProjectRule) {
  const grants = (permission: string) => builtinRoleGrants({ role, permission });
  const authz = createApiFixture<AuthzApi>({
    hasPermission: async ({ permission }) => grants(permission),
    canBatchByIds: async (input: AuthzCanBatchByIdsInput) => ({
      teams: new Map(input.teams.map((team) => [team.teamId, grants(input.permission)])),
      projects: new Map(
        input.projects.map((project) => [project.projectId, grants(input.permission)]),
      ),
      organizationRole: null,
    }),
  });
  const scopes = DataPrivacyProjectScopeService.create({
    repository: MemoryDataPrivacyProjectScopeRepository.create(),
  });
  return DataPrivacySnapshotService.create({
    policies: createApiFixture<SnapshotPolicies>(
      {
        getResolvedForProject: async () => effective,
        listOrganizationRules: async () => [rule],
      },
      "snapshot policies",
    ),
    directory,
    scopes,
    permissions: DataPrivacyPermissionsService.create({ authz }),
    apiKeys: { listAll: async () => [] },
    acceptance: { isAccepted: async () => true },
    financing: { describe: async () => ({ kind: "none" }) },
    namesRules: PiiNamesRuleCountService.create({ scopes }),
  }).getSnapshot({ userId: "user-1", projectId: "web-app" });
}

describe("given an Admins-only rule on project web-app", () => {
  describe("when a project Member opens Settings > Data Privacy", () => {
    /** @scenario "A project Member sees the policy that applies but not the project rule to edit" */
    it("lists no project rule and offers no project to write one at", async () => {
      const snapshot = await snapshotAs("member");

      expect(snapshot.rules).toEqual([]);
      expect(snapshot.available.projects).toEqual([]);
    });

    it("still shows them the policy in force on the project", async () => {
      const snapshot = await snapshotAs("member");

      expect(snapshot.effective.categories.input).toEqual({
        disposition: "restrict",
        audience: { ...PLATFORM_DEFAULT_DATA_PRIVACY.categories.input.audience, admins: true },
      });
    });
  });

  describe("when a project Admin opens it", () => {
    /** @scenario "A project Member sees the policy that applies but not the project rule to edit" */
    it("lists the project rule and offers the project to write at", async () => {
      const snapshot = await snapshotAs("admin");

      expect(snapshot.rules.map((rule) => [rule.scopeType, rule.scopeId])).toEqual([
        ["PROJECT", "web-app"],
      ]);
      expect(snapshot.available.projects.map((project) => project.id)).toEqual(["web-app"]);
    });
  });
});

describe("given a project rule that hides names", () => {
  /** @scenario "The self-hosted rule drawer asks for no license once a rule hides names" */
  it.each(["admin", "member"] as const)("counts it for a project %s", async (role) => {
    const config = { pii: { level: "strict" as const } };

    const snapshot = await snapshotAs(role, { ...adminsOnlyProjectRule, config });

    expect(dataPrivacySnapshotSchema.parse(snapshot).rulesHidingNames).toBe(1);
    expect(snapshot.rules).toHaveLength(role === "admin" ? 1 : 0);
  });

  /** @scenario "A rule left on something archived changes no warning" */
  it.each([
    { scopeType: "PROJECT", scopeId: "web-app", counted: 1 },
    { scopeType: "TEAM", scopeId: "team-old", counted: 0 },
  ] as const)("marks a rule on $scopeId when it does not count", async ({ counted, ...scope }) => {
    const config = { pii: { level: "strict" as const } };
    const read = await snapshotAs("admin", { ...adminsOnlyProjectRule, ...scope, config });

    const snapshot = dataPrivacySnapshotSchema.parse(read);
    expect(snapshot.rulesHidingNames).toBe(counted);
    expect(snapshot.rules[0]?.hidesNamesNowhere).toBe(counted ? undefined : true);
  });

  it("does not count a rule that hides no names", async () => {
    expect((await snapshotAs("admin")).rulesHidingNames).toBe(0);
  });
});

describe("given a rule of a later release that passes this one's limits", () => {
  /** @scenario "The settings page shows a rule read in part as it is enforced" */
  it("lists the rule with every pattern that is enforced", async () => {
    const customAttributes = Array.from({ length: 51 }, (_, index) => ({
      pattern: `user.${index}.${"x".repeat(300)}`,
      disposition: "drop" as const,
    }));
    const config = { categories: { input: { disposition: "drop" as const } }, customAttributes };

    const snapshot = await snapshotAs("admin", { ...adminsOnlyProjectRule, config });

    expect(dataPrivacySnapshotSchema.parse(snapshot).rules[0]?.config).toEqual(config);
  });
});
