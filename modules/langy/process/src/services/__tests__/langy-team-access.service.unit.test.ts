/**
 * Who is on a project's team, decided live from authz on every call (ADR-232 decision 6).
 * @vitest-environment node
 * @see specs/langy/team-conversation.feature
 */
import type { AuthzPermission } from "@langwatch/authorization";
import {
  builtinRolePermissions,
  type AuthzAccessBinding,
  type AuthzApi,
  type BuiltinRoleKey,
} from "@langwatch/authz-contract";
import { LANGY_TEAM_KEY_PERMISSIONS } from "@langwatch/langy-contract";
import { GroupNotFoundError, type OrganizationApi } from "@langwatch/organization-contract";
import { AggregateProjectIsReadOnlyError, type ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi, UserProfile } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { LangyTeamAccessService } from "../langy-team-access.service.ts";

const PROJECT_ID = "project-1";
const ORGANIZATION_ID = "organization-1";
const DROPPED_PERMISSION = "traces:create";
const ASKED_BY_MEMBER = { projectId: PROJECT_ID, userId: "member-1" };

function roleHolding(role: BuiltinRoleKey): AuthzPermission[] {
  return [...builtinRolePermissions(role)] as AuthzPermission[];
}

/** A custom role with every permission of the team key but one. */
const ALL_BUT_ONE = roleHolding("member").filter((permission) => permission !== DROPPED_PERMISSION);

function binding({ userId, name }: { userId: string; name: string }): AuthzAccessBinding {
  return {
    id: `binding-${userId}`,
    organizationId: ORGANIZATION_ID,
    userId,
    groupId: null,
    apiKeyId: null,
    role: "MEMBER",
    customRoleId: null,
    scopeType: "PROJECT",
    scopeId: PROJECT_ID,
    createdAt: new Date(0),
    user: { id: userId, name, email: null, image: `https://faces.test/${userId}.png` },
    group: null,
    apiKey: null,
    customRole: null,
  };
}

/** A role granted to a group: authz names the group, never its people. */
function groupBinding({ groupId }: { groupId: string }): AuthzAccessBinding {
  return {
    ...binding({ userId: groupId, name: groupId }),
    id: `binding-${groupId}`,
    userId: null,
    groupId,
    user: null,
    group: { id: groupId, name: groupId, scimSource: null },
  };
}

function face(userId: string) {
  return { userId, name: userId, image: `https://faces.test/${userId}.png` };
}

function harness({
  held,
  kind = "application",
  isPersonal = false,
  released = true,
  grantedDirectly = [...held.keys()],
  groups = new Map(),
  releaseTargets = [],
  failure,
}: {
  /** What each person holds at the project right now; read again on every ask. */
  held: Map<string, AuthzPermission[]>;
  kind?: string;
  isPersonal?: boolean;
  released?: boolean;
  /** People with a role binding of their own; the rest are reached only through `groups`. */
  grantedDirectly?: string[];
  /** Each group granted a role, with its people; a group missing here was deleted. */
  groups?: Map<string, string[]>;
  /** Every target the release flag was asked under, in order. */
  releaseTargets?: unknown[];
  /** Thrown by authz when it reads a person's grants, as an outage would. */
  failure?: Error;
}) {
  const authz = createApiFixture<AuthzApi>({
    getScope: async () => ({
      type: "project",
      id: PROJECT_ID,
      teamId: "team-1",
      organizationId: ORGANIZATION_ID,
      kind,
    }),
    effectivePermissions: async ({ principal }) => {
      if (failure) throw failure;
      return principal.type === "user" ? (held.get(principal.id) ?? []) : [];
    },
    listOrganizationBindings: async () => [
      ...grantedDirectly.map((userId) => binding({ userId, name: userId })),
      ...[...groups.keys(), "deleted-group"].map((groupId) => groupBinding({ groupId })),
    ],
  });
  const organizations = createApiFixture<Pick<OrganizationApi, "getGroupWithScopeNames">>({
    getGroupWithScopeNames: async ({ groupId }) => {
      const members = groups.get(groupId);
      if (!members) throw new GroupNotFoundError(groupId);
      return {
        id: groupId,
        name: groupId,
        slug: groupId,
        externalId: null,
        scimSource: null,
        grants: [],
        members: members.map((userId) => ({ ...face(userId), email: null })),
      };
    },
  });
  const projects = createApiFixture<Pick<ProjectApi, "findIdentity">>({
    findIdentity: async (id) => ({
      id,
      name: "Shop",
      slug: "shop",
      teamId: "team-1",
      organizationId: ORGANIZATION_ID,
      isPersonal,
      ownerUserId: null,
      kind,
    }),
  });
  const teamRelease = {
    isTeamReleased: async (target: unknown) => {
      releaseTargets.push(target);
      return released;
    },
  };
  const users = createApiFixture<Pick<UserApi, "findById">>({
    findById: async ({ id }) => ({ id, email: `${id}@shop.test` }) as UserProfile,
  });

  return LangyTeamAccessService.create({ authz, projects, organizations, teamRelease, users });
}

describe("LangyTeamAccessService", () => {
  describe("given the team key's permission set", () => {
    it("is held by a Member and an Admin, and not by a Viewer or a lite member", () => {
      const holds = (role: BuiltinRoleKey) =>
        LANGY_TEAM_KEY_PERMISSIONS.every((permission) =>
          builtinRolePermissions(role).has(permission),
        );

      expect(holds("member")).toBe(true);
      expect(holds("admin")).toBe(true);
      expect(holds("viewer")).toBe(false);
      expect(holds("lite-member")).toBe(false);
      expect(LANGY_TEAM_KEY_PERMISSIONS).toContain(DROPPED_PERMISSION);
      expect(LANGY_TEAM_KEY_PERMISSIONS.some((p) => p.startsWith("langy:"))).toBe(false);
    });
  });

  describe("when a person's membership is asked", () => {
    /** @scenario "A person with every permission of the team key is a team member" */
    it("answers true for a person holding every permission of the team key", async () => {
      const service = harness({ held: new Map([["member-1", roleHolding("member")]]) });

      await expect(
        service.isTeamMember({ userId: "member-1", projectId: PROJECT_ID }),
      ).resolves.toBe(true);
    });

    /** @scenario "A custom role that lacks one permission of the team key is not a team member" */
    it("answers false for a custom role lacking one permission of the team key", async () => {
      const service = harness({ held: new Map([["custom-1", ALL_BUT_ONE]]) });

      await expect(
        service.isTeamMember({ userId: "custom-1", projectId: PROJECT_ID }),
      ).resolves.toBe(false);
    });

    it("answers false for a lite member", async () => {
      const service = harness({ held: new Map([["lite-1", roleHolding("lite-member")]]) });

      await expect(service.isTeamMember({ userId: "lite-1", projectId: PROJECT_ID })).resolves.toBe(
        false,
      );
    });

    it("asks again on every call, so a removed permission counts at once", async () => {
      const held = new Map([["member-1", roleHolding("member")]]);
      const service = harness({ held });

      await expect(
        service.isTeamMember({ userId: "member-1", projectId: PROJECT_ID }),
      ).resolves.toBe(true);
      held.set("member-1", ALL_BUT_ONE);
      await expect(
        service.isTeamMember({ userId: "member-1", projectId: PROJECT_ID }),
      ).resolves.toBe(false);
    });

    it("answers false in a personal project, which has private chats only", async () => {
      const service = harness({
        held: new Map([["member-1", roleHolding("member")]]),
        isPersonal: true,
      });

      await expect(
        service.isTeamMember({ userId: "member-1", projectId: PROJECT_ID }),
      ).resolves.toBe(false);
    });

    it("asks the release by the person's id and email, under the project's organisation", async () => {
      const releaseTargets: unknown[] = [];
      const service = harness({
        held: new Map([["member-1", roleHolding("member")]]),
        releaseTargets,
      });

      await service.isTeamReleasedFor({
        userId: "member-1",
        projectId: PROJECT_ID,
        organizationId: ORGANIZATION_ID,
      });

      expect(releaseTargets).toEqual([
        {
          user: { id: "member-1", email: "member-1@shop.test" },
          projectId: PROJECT_ID,
          organizationId: ORGANIZATION_ID,
        },
      ]);
    });

    it("answers membership alone, leaving the release to the team gate", async () => {
      const releaseTargets: unknown[] = [];
      const service = harness({
        held: new Map([["member-1", roleHolding("member")]]),
        released: false,
        releaseTargets,
      });

      await expect(
        service.isTeamMember({ userId: "member-1", projectId: PROJECT_ID }),
      ).resolves.toBe(true);
      expect(releaseTargets).toEqual([]);
    });

    /** @scenario "An aggregate project has no team Langy" */
    it("refuses an aggregate project as read-only", async () => {
      const service = harness({
        held: new Map([["admin-1", roleHolding("admin")]]),
        kind: "aggregate",
      });

      await expect(
        service.isTeamMember({ userId: "admin-1", projectId: PROJECT_ID }),
      ).rejects.toBeInstanceOf(AggregateProjectIsReadOnlyError);
    });
  });

  describe("when the panel asks for the project's team", () => {
    const everyone = () =>
      new Map([
        ["member-1", roleHolding("member")],
        ["admin-1", roleHolding("admin")],
        ["custom-1", ALL_BUT_ONE],
        ["lite-1", roleHolding("lite-member")],
      ]);
    const NO_TEAM = {
      canTeam: false,
      members: [],
      membersTruncated: false,
      latestTeamConversationId: null,
    };

    it("answers team, listing only the people holding every permission of the key", async () => {
      await expect(
        harness({ held: everyone() }).resolvePanelAccess(ASKED_BY_MEMBER),
      ).resolves.toEqual({
        canTeam: true,
        members: [
          { userId: "member-1", name: "member-1", image: "https://faces.test/member-1.png" },
          { userId: "admin-1", name: "admin-1", image: "https://faces.test/admin-1.png" },
        ],
        membersTruncated: false,
      });
    });

    it("keeps the caller in the list when the cap leaves them undecided, and says it cut", async () => {
      const others = Array.from({ length: 500 }, (_, index) => `viewer-${index}`);
      const held = new Map<string, AuthzPermission[]>([
        ...others.map((userId): [string, AuthzPermission[]] => [userId, roleHolding("viewer")]),
        ["member-1", roleHolding("member")],
      ]);

      await expect(harness({ held }).resolvePanelAccess(ASKED_BY_MEMBER)).resolves.toEqual({
        canTeam: true,
        members: [face("member-1")],
        membersTruncated: true,
      });
    });

    it("lists a person reached only through a group, once, if they hold the team key", async () => {
      const held = new Map([
        ["member-1", roleHolding("member")],
        ["grouped-1", roleHolding("member")],
        ["grouped-lite-1", roleHolding("lite-member")],
      ]);
      const service = harness({
        held,
        grantedDirectly: ["member-1"],
        groups: new Map([["group-1", ["grouped-1", "grouped-lite-1", "member-1"]]]),
      });

      await expect(service.resolvePanelAccess(ASKED_BY_MEMBER)).resolves.toEqual({
        canTeam: true,
        members: [face("member-1"), face("grouped-1")],
        membersTruncated: false,
      });
    });

    it("answers no team, naming nobody, to a person who is not on the team", async () => {
      const service = harness({ held: everyone() });

      await expect(
        service.resolvePanelAccess({ projectId: PROJECT_ID, userId: "custom-1" }),
      ).resolves.toEqual(NO_TEAM);
      await expect(
        service.resolvePanelAccess({ projectId: PROJECT_ID, userId: "lite-1" }),
      ).resolves.toEqual(NO_TEAM);
    });

    it("answers no team in a personal project or while team Langy is not released", async () => {
      await expect(
        harness({ held: everyone(), isPersonal: true }).resolvePanelAccess(ASKED_BY_MEMBER),
      ).resolves.toEqual(NO_TEAM);
      await expect(
        harness({ held: everyone(), released: false }).resolvePanelAccess(ASKED_BY_MEMBER),
      ).resolves.toEqual(NO_TEAM);
    });

    it("answers no team in an aggregate project rather than refusing", async () => {
      await expect(
        harness({ held: everyone(), kind: "aggregate" }).resolvePanelAccess(ASKED_BY_MEMBER),
      ).resolves.toEqual(NO_TEAM);
    });

    it("asks the release once, for a single lookup of the project's scope", async () => {
      const releaseTargets: unknown[] = [];

      await harness({ held: everyone(), releaseTargets }).resolvePanelAccess(ASKED_BY_MEMBER);

      expect(releaseTargets).toHaveLength(1);
    });

    it("passes on an unexpected failure rather than answering no team", async () => {
      const outage = new Error("authz unavailable");
      const service = harness({ held: everyone(), failure: outage });

      await expect(service.resolvePanelAccess(ASKED_BY_MEMBER)).rejects.toBe(outage);
    });
  });
});
