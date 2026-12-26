import {
  GrantExceedsCallerPermissionsError,
  OrgExclusivePermissionScopeError,
  permissionsConferred,
  type AuthzApi,
} from "@langwatch/authz-contract";
import {
  GroupRoleNotAssignableError,
  UserNotInOrganizationError,
  type OrganizationGroup,
  type OrganizationTeam,
} from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import type { GroupIdentity } from "../../features/group/services/group-identity.service.ts";
import type { PersonalWorkspaceIdentity } from "../../features/personal-workspace/services/personal-workspace-identity.service.ts";
import { OrganizationService } from "../../services/organization.service.ts";
import type { TeamIdentity } from "../../services/team-identity.service.ts";
import type { GroupRepository } from "../group.repository.ts";
import type { OrganizationRepository } from "../organization.repository.ts";
import type { TeamRepository } from "../team.repository.ts";

const group: OrganizationGroup = {
  id: "group_1",
  organizationId: "org_1",
  name: "Reviewers",
  slug: "reviewers",
  externalId: null,
  scimSource: null,
  createdAt: new Date(1),
  updatedAt: new Date(1),
};

const team: OrganizationTeam = {
  id: "team_1",
  organizationId: "org_1",
  name: "Team",
  slug: "team",
  isPersonal: false,
  ownerUserId: null,
  archivedAt: null,
  createdAt: new Date(1),
  updatedAt: new Date(1),
};

function buildService(options?: {
  customRolePermissions?: string[];
  /** Permissions the caller lacks at every scope it grants at. */
  beyondCaller?: string[];
  grantsFailure?: Error;
  organizationMembersFailure?: Error;
  /** The stored group every read resolves to; a `scimSource` makes it directory-managed. */
  storedGroup?: OrganizationGroup;
}) {
  const storedGroup = options?.storedGroup ?? group;
  const groupRepository = {
    get: vi.fn().mockResolvedValue(storedGroup),
    listAll: vi.fn().mockResolvedValue({
      data: [{ ...group, memberCount: 0 }],
      pagination: { page: 1, limit: 50, total: 1 },
    }),
    findForMember: vi.fn().mockResolvedValue([{ ...group, memberCount: 1 }]),
    findIdsForMember: vi.fn().mockResolvedValue(["group_1", "group_2"]),
    findMembers: vi.fn().mockResolvedValue([]),
    findMembersForGroups: vi.fn().mockResolvedValue(new Map()),
    nextAvailableSlug: vi.fn().mockResolvedValue("reviewers"),
    create: vi.fn().mockResolvedValue(group),
    rename: vi.fn().mockResolvedValue(group),
    delete: vi.fn().mockResolvedValue(undefined),
    addMember: vi.fn().mockResolvedValue(undefined),
    removeMember: vi.fn().mockResolvedValue(undefined),
    applyEdits: vi.fn().mockResolvedValue(undefined),
  } satisfies Record<keyof GroupRepository, unknown>;

  const teamRepository = createApiFixture<TeamRepository>({
    get: vi.fn().mockResolvedValue(team),
    getOrganizationMembers: options?.organizationMembersFailure
      ? vi.fn().mockRejectedValue(options.organizationMembersFailure)
      : vi.fn().mockImplementation(({ userIds }) => Promise.resolve(userIds)),
  });

  const authz = {
    getScope: vi.fn().mockImplementation((input) => {
      if (input.organizationId) {
        return Promise.resolve({ type: "organization", id: input.organizationId });
      }
      if (input.teamId) {
        return Promise.resolve({
          type: "team",
          id: input.teamId,
          organizationId: "org_1",
        });
      }
      return Promise.resolve({
        type: "project",
        id: input.projectId,
        teamId: "team_1",
        organizationId: "org_1",
      });
    }),
    listUserCreatedRoles: vi.fn().mockResolvedValue([
      {
        id: "role_1",
        name: "Role",
        description: null,
        permissions: options?.customRolePermissions ?? ["project:view"],
        organizationId: "org_1",
        createdAt: new Date(1),
        updatedAt: new Date(1),
      },
    ]),
    listGroupBindings: vi.fn().mockResolvedValue([]),
    listOrganizationBindings: vi.fn().mockResolvedValue([]),
    // The caller's ceiling: what it lacks at a scope (none, unless a test says so).
    findPermissionsBeyondCaller: vi.fn().mockResolvedValue(options?.beyondCaller ?? []),
    findRolePermissions: vi.fn().mockResolvedValue([
      {
        id: "role_1",
        name: "Role",
        permissions: options?.customRolePermissions ?? ["project:view"],
      },
    ]),
  };

  const grants = {
    attachBindings: options?.grantsFailure
      ? vi.fn().mockRejectedValue(options.grantsFailure)
      : vi.fn().mockResolvedValue({ attached: ["binding_1"], duplicates: [] }),
    revokeBindings: vi.fn().mockResolvedValue(undefined),
    revokeBindingsWhere: vi.fn().mockResolvedValue(0),
    invalidateOrganization: vi.fn().mockResolvedValue(undefined),
  };
  const authzApi = createApiFixture<AuthzApi>({ ...authz, ...grants });

  const service = OrganizationService.create({
    repository: {} as OrganizationRepository,
    teams: teamRepository,
    groups: groupRepository,
    identities: {} as PersonalWorkspaceIdentity,
    teamIdentities: {} as TeamIdentity,
    groupIdentities: {
      createGroupId: () => "group_1",
      createBindingId: () => "binding_1",
      slugify: () => "reviewers",
    } as GroupIdentity,
    authz: authzApi,
    grants: authzApi,
  });

  return { service, groupRepository, teamRepository, authz, grants };
}

describe("OrganizationService groups", () => {
  it("validates all members before it creates a group", async () => {
    const failure = new UserNotInOrganizationError("foreign_user");
    const { service, groupRepository, teamRepository } = buildService({
      organizationMembersFailure: failure,
    });

    await expect(
      service.createGroup({
        organizationId: "org_1",
        name: "Reviewers",
        memberIds: ["member_1", "foreign_user", "member_1"],
        caller: { type: "user", id: "actor_1" },
        actor: { type: "user", id: "actor_1" },
      }),
    ).rejects.toBe(failure);

    expect(teamRepository.getOrganizationMembers).toHaveBeenCalledWith({
      organizationId: "org_1",
      grantingAccess: true,
      userIds: ["member_1", "foreign_user"],
    });
    expect(groupRepository.create).not.toHaveBeenCalled();
  });

  it("refuses an organization-only custom permission below organization scope", async () => {
    const { service, groupRepository } = buildService({
      customRolePermissions: ["organization:manage"],
    });

    await expect(
      service.createGroup({
        organizationId: "org_1",
        name: "Reviewers",
        grants: [
          {
            role: "CUSTOM",
            customRoleId: "role_1",
            scopeType: "TEAM",
            scopeId: "team_1",
          },
        ],
        caller: { type: "user", id: "actor_1" },
        actor: { type: "user", id: "actor_1" },
      }),
    ).rejects.toBeInstanceOf(OrgExclusivePermissionScopeError);

    expect(groupRepository.create).not.toHaveBeenCalled();
  });

  describe("when a member's groups are read on an organization with no Enterprise plan", () => {
    /**
     * A group binding grants permissions on every plan — the resolver applies no plan
     * check — so the member drawer reads them on every plan too. The service is composed
     * with no plan provider at all, which is what makes that structural rather than a
     * branch someone can flip.
     */
    /** @scenario "Group access is listed on every plan" */
    it("lists the member's groups with the access each one grants", async () => {
      const { service, authz, groupRepository } = buildService();
      groupRepository.findForMember.mockResolvedValue([{ ...group, memberCount: 1 }]);
      vi.mocked(authz.listOrganizationBindings).mockResolvedValue([
        {
          id: "binding_1",
          organizationId: "org_1",
          groupId: "group_1",
          userId: null,
          apiKeyId: null,
          role: "VIEWER",
          customRoleId: null,
          scopeType: "TEAM",
          scopeId: "team_1",
          createdAt: new Date(1),
          user: null,
          group: null,
          apiKey: null,
          customRole: null,
        },
      ]);

      await expect(
        service.listGroupsForMember({ organizationId: "org_1", userId: "user_1" }),
      ).resolves.toMatchObject([
        { id: "group_1", name: "Reviewers", grants: [{ role: "VIEWER" }] },
      ]);
    });
  });

  describe("when only the ids of a member's groups are read", () => {
    /** @scenario "Reading a member's group ids reads no access grants" */
    it("answers from the membership read and never lists the organization's bindings", async () => {
      const { service, authz, groupRepository } = buildService();

      await expect(
        service.groupService.listGroupIdsForMember({ organizationId: "org_1", userId: "user_1" }),
      ).resolves.toEqual(["group_1", "group_2"]);

      expect(groupRepository.findIdsForMember).toHaveBeenCalledWith({
        organizationId: "org_1",
        userId: "user_1",
      });
      expect(authz.listOrganizationBindings).not.toHaveBeenCalled();
      expect(authz.listGroupBindings).not.toHaveBeenCalled();
    });
  });

  describe("when a binding names a role the organization cannot grant", () => {
    /**
     * `listUserCreatedRoles` answers only the roles this organization created, so a
     * foreign role and a role reserved for a service key are the same absence — and both
     * have to be refused before anything is attached.
     */
    /** @scenario "A custom role from another organization cannot be bound to a group" */
    it("refuses a custom role belonging to another organization and attaches nothing", async () => {
      const { service, authz, grants } = buildService();

      await expect(
        service.addGroupGrant({
          organizationId: "org_1",
          groupId: "group_1",
          grant: {
            role: "CUSTOM",
            customRoleId: "role_from_another_org",
            scopeType: "TEAM",
            scopeId: "team_1",
          },
          caller: { type: "user", id: "user_1" },
          actor: { type: "user", id: "user_1" },
        }),
      ).rejects.toBeInstanceOf(GroupRoleNotAssignableError);

      expect(authz.listUserCreatedRoles).toHaveBeenCalledWith({ organizationId: "org_1" });
      expect(grants.attachBindings).not.toHaveBeenCalled();
    });

    /** @scenario "An API key's system role cannot be bound to a group" */
    it("refuses a role reserved for a service API key and attaches nothing", async () => {
      const { service, authz, grants } = buildService();
      // The key's private role exists in this organization; it is not user-created, so
      // the assignable list never carries it.
      vi.mocked(authz.listUserCreatedRoles).mockResolvedValue([]);

      await expect(
        service.addGroupGrant({
          organizationId: "org_1",
          groupId: "group_1",
          grant: {
            role: "CUSTOM",
            customRoleId: "api_key_system_role",
            scopeType: "TEAM",
            scopeId: "team_1",
          },
          caller: { type: "user", id: "user_1" },
          actor: { type: "user", id: "user_1" },
        }),
      ).rejects.toBeInstanceOf(GroupRoleNotAssignableError);

      expect(grants.attachBindings).not.toHaveBeenCalled();
    });
  });

  /** @scenario "A group receives scoped access" */
  it("writes a user-created role at a scope of its organization through the AuthZ grants service", async () => {
    const { service, grants, groupRepository } = buildService();

    await service.addGroupGrant({
      organizationId: "org_1",
      groupId: "group_1",
      grant: { role: "CUSTOM", customRoleId: "role_1", scopeType: "TEAM", scopeId: "team_1" },
      caller: { type: "user", id: "actor_1" },
      actor: { type: "user", id: "actor_1" },
    });

    expect(grants.attachBindings).toHaveBeenCalledWith(
      expect.objectContaining({
        bindings: [
          expect.objectContaining({
            principal: { groupId: "group_1" },
            customRoleId: "role_1",
            scopeType: "TEAM",
            scopeId: "team_1",
          }),
        ],
      }),
    );
    expect(Object.keys(groupRepository).filter((name) => /binding/i.test(name))).toEqual([]);
  });

  /** @scenario "A group bound twice to the same role and scope holds both bindings" */
  it("writes an identical group binding rather than refusing it", async () => {
    const { service, grants } = buildService();

    await service.addGroupGrant({
      organizationId: "org_1",
      groupId: "group_1",
      grant: {
        role: "MEMBER",
        scopeType: "TEAM",
        scopeId: "team_1",
      },
      caller: { type: "user", id: "actor_1" },
      actor: { type: "user", id: "actor_1" },
    });

    expect(grants.attachBindings).toHaveBeenCalledWith(
      expect.objectContaining({ onDuplicate: "attach" }),
    );
  });

  it("returns group persistence and AuthZ bindings through one service", async () => {
    const { service, authz } = buildService();
    vi.mocked(authz.listGroupBindings).mockResolvedValue([
      {
        id: "binding_1",
        organizationId: "org_1",
        userId: null,
        groupId: "group_1",
        apiKeyId: null,
        role: "MEMBER",
        customRoleId: null,
        scopeType: "TEAM",
        scopeId: "team_1",
        createdAt: new Date(1),
        user: null,
        group: null,
        apiKey: null,
        customRole: null,
      },
    ]);

    await expect(
      service.getGroup({ organizationId: "org_1", groupId: "group_1" }),
    ).resolves.toMatchObject({
      id: "group_1",
      grants: [{ id: "binding_1", scopeId: "team_1" }],
    });
  });

  /** Guards belong in the service, not the REST layer that turns refusals to status. */
  describe("given a group its identity provider owns", () => {
    const directoryManaged: OrganizationGroup = { ...group, scimSource: "okta" };

    /** @scenario PATCH /api/groups/:id rejects rename of SCIM-managed group */
    it("refuses a rename and writes nothing", async () => {
      const { service, groupRepository } = buildService({ storedGroup: directoryManaged });

      await expect(
        service.renameGroup({
          organizationId: "org_1",
          groupId: "group_1",
          name: "New Name",
        }),
      ).rejects.toMatchObject({ code: "scim_managed_group" });

      expect(groupRepository.rename).not.toHaveBeenCalled();
    });

    /** @scenario DELETE /api/groups/:id rejects deleting a SCIM-managed group */
    it("refuses a delete and leaves the group and its bindings in place", async () => {
      const { service, groupRepository, grants } = buildService({
        storedGroup: directoryManaged,
      });

      await expect(
        service.deleteGroup({
          organizationId: "org_1",
          groupId: "group_1",
          actor: { type: "user", id: "actor_1" },
        }),
      ).rejects.toMatchObject({ code: "scim_managed_group" });

      expect(groupRepository.delete).not.toHaveBeenCalled();
      expect(grants.revokeBindingsWhere).not.toHaveBeenCalled();
    });

    /**
     * The one caller allowed through is the directory sync itself, which asks
     * for the deletion the directory has already made.
     */
    it("deletes it for a caller that names itself the directory", async () => {
      const { service, groupRepository } = buildService({ storedGroup: directoryManaged });

      await service.deleteGroup({
        organizationId: "org_1",
        groupId: "group_1",
        allowScimManaged: true,
        actor: { type: "user", id: "actor_1" },
      });

      expect(groupRepository.delete).toHaveBeenCalledOnce();
    });

    /** @scenario POST /api/groups/:id/members rejects adding to SCIM-managed group */
    it("refuses a member being added", async () => {
      const { service, groupRepository } = buildService({ storedGroup: directoryManaged });

      await expect(
        service.addGroupMember({
          caller: { type: "user", id: "actor_1" },
          organizationId: "org_1",
          groupId: "group_1",
          userId: "member_1",
        }),
      ).rejects.toMatchObject({ code: "scim_managed_group" });

      expect(groupRepository.addMember).not.toHaveBeenCalled();
    });

    /** @scenario DELETE /api/groups/:id/members/:userId rejects removal from SCIM group */
    it("refuses a member being removed", async () => {
      const { service, groupRepository } = buildService({ storedGroup: directoryManaged });

      await expect(
        service.removeGroupMember({
          organizationId: "org_1",
          groupId: "group_1",
          userId: "member_1",
        }),
      ).rejects.toMatchObject({ code: "scim_managed_group" });

      expect(groupRepository.removeMember).not.toHaveBeenCalled();
    });
  });

  describe("when a member is added to a group", () => {
    /** @scenario POST /api/groups/:id/members rejects non-org user */
    it("refuses somebody the organization does not have", async () => {
      const failure = new UserNotInOrganizationError("outsider");
      const { service, groupRepository, teamRepository } = buildService({
        organizationMembersFailure: failure,
      });

      await expect(
        service.addGroupMember({
          caller: { type: "user", id: "actor_1" },
          organizationId: "org_1",
          groupId: "group_1",
          userId: "outsider",
        }),
      ).rejects.toMatchObject({ code: "user_not_in_organization" });

      expect(teamRepository.getOrganizationMembers).toHaveBeenCalledWith({
        organizationId: "org_1",
        grantingAccess: true,
        userIds: ["outsider"],
      });
      expect(groupRepository.addMember).not.toHaveBeenCalled();
    });
  });

  describe("when a group's membership changes", () => {
    /** @scenario "A group membership change retires the organization's cached grants" */
    it("bumps the organization's epoch after adding a member", async () => {
      const { service, groupRepository, grants } = buildService();
      const order: string[] = [];
      groupRepository.addMember.mockImplementation(async () => {
        order.push("addMember");
      });
      grants.invalidateOrganization.mockImplementation(async () => {
        order.push("invalidate");
      });

      await service.addGroupMember({
        organizationId: "org_1",
        groupId: "group_1",
        userId: "u_1",
        caller: { type: "user", id: "actor_1" },
      });

      expect(grants.invalidateOrganization).toHaveBeenCalledWith({ organizationId: "org_1" });
      expect(order).toEqual(["addMember", "invalidate"]);
    });

    it("bumps the organization's epoch after removing a member", async () => {
      const { service, grants } = buildService();

      await service.removeGroupMember({
        organizationId: "org_1",
        groupId: "group_1",
        userId: "u_1",
      });

      expect(grants.invalidateOrganization).toHaveBeenCalledWith({ organizationId: "org_1" });
    });

    it("bumps the epoch for an edit that changes members, and not for a rename alone", async () => {
      const { service, grants } = buildService();
      const edit = {
        organizationId: "org_1",
        groupId: "group_1",
        rename: null,
        grantIdsToRevoke: [],
        grantsToCreate: [],
        memberUserIdsToAdd: [],
        memberUserIdsToRemove: [],
        caller: { type: "user" as const, id: "actor_1" },
        actor: { type: "user" as const, id: "actor_1" },
      };

      await service.applyGroupEdits({ ...edit, rename: { name: "Renamed" } });
      expect(grants.invalidateOrganization).not.toHaveBeenCalled();

      await service.applyGroupEdits({ ...edit, memberUserIdsToRemove: ["u_1"] });
      expect(grants.invalidateOrganization).toHaveBeenCalledWith({ organizationId: "org_1" });
    });
  });

  describe("when an edit both revokes a group binding and removes a member", () => {
    /** @scenario "Revoking an orphaned group binding runs before the membership edit commits" */
    it("revokes the group's bindings before applying the membership edit", async () => {
      const { service, groupRepository, authz, grants } = buildService();
      (authz.listGroupBindings as ReturnType<typeof vi.fn>).mockResolvedValue([
        {
          id: "binding_1",
          groupId: "group_1",
          role: "MEMBER",
          customRoleId: null,
          customRole: null,
          scopeType: "TEAM",
          scopeId: "team_1",
        },
      ]);
      const order: string[] = [];
      (grants.revokeBindings as ReturnType<typeof vi.fn>).mockImplementation(async () => {
        order.push("revoke");
      });
      (groupRepository.applyEdits as ReturnType<typeof vi.fn>).mockImplementation(async () => {
        order.push("applyEdits");
      });

      await service.applyGroupEdits({
        organizationId: "org_1",
        groupId: "group_1",
        rename: null,
        grantIdsToRevoke: ["binding_1"],
        grantsToCreate: [],
        memberUserIdsToAdd: [],
        memberUserIdsToRemove: ["user_removed"],
        caller: { type: "user", id: "actor_1" },
        actor: { type: "user", id: "actor_1" },
      });

      expect(grants.revokeBindings).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: "org_1",
          bindingIds: ["binding_1"],
        }),
      );
      expect(order).toEqual(["revoke", "applyEdits"]);
    });
  });

  describe("when an edit removes a binding, changes membership and adds a binding", () => {
    const edit = {
      organizationId: "org_1",
      groupId: "group_1",
      rename: null,
      grantIdsToRevoke: ["binding_1"],
      grantsToCreate: [{ role: "MEMBER" as const, scopeType: "TEAM" as const, scopeId: "team_1" }],
      memberUserIdsToAdd: [],
      memberUserIdsToRemove: ["user_removed"],
      caller: { type: "user" as const, id: "actor_1" },
      actor: { type: "user" as const, id: "actor_1" },
    };
    const heldBinding = {
      id: "binding_1",
      groupId: "group_1",
      role: "MEMBER",
      customRoleId: null,
      customRole: null,
      scopeType: "TEAM",
      scopeId: "team_1",
    };

    /** @scenario "A group batch edit partially fails" */
    it("revokes access, then changes membership, and attaches new access last", async () => {
      const { service, groupRepository, authz, grants } = buildService();
      (authz.listGroupBindings as ReturnType<typeof vi.fn>).mockResolvedValue([heldBinding]);
      const order: string[] = [];
      (grants.revokeBindings as ReturnType<typeof vi.fn>).mockImplementation(async () => {
        order.push("revoke");
      });
      (groupRepository.applyEdits as ReturnType<typeof vi.fn>).mockImplementation(async () => {
        order.push("applyEdits");
      });
      (grants.attachBindings as ReturnType<typeof vi.fn>).mockImplementation(async () => {
        order.push("attach");
      });

      await service.applyGroupEdits(edit);

      expect(order).toEqual(["revoke", "applyEdits", "attach"]);
    });

    /** @scenario "A group batch edit partially fails" */
    it("attaches nothing when the membership edit fails after the revocation", async () => {
      const { service, groupRepository, authz, grants } = buildService();
      (authz.listGroupBindings as ReturnType<typeof vi.fn>).mockResolvedValue([heldBinding]);
      (groupRepository.applyEdits as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error("the membership write failed"),
      );

      await expect(service.applyGroupEdits(edit)).rejects.toThrow("the membership write failed");

      expect(grants.revokeBindings).toHaveBeenCalledTimes(1);
      expect(grants.attachBindings).not.toHaveBeenCalled();
    });
  });
});

describe("given a caller who lacks part of what a group write would confer", () => {
  const CALLER = { type: "user" as const, id: "manager_1" };
  const ACTOR = { type: "user" as const, id: "manager_1" };
  const TEAM_ADMIN = { role: "ADMIN" as const, scopeType: "TEAM" as const, scopeId: "team_1" };
  /** What authz is asked about a team ADMIN grant: the caller, that team, what the role confers. */
  const TEAM_ADMIN_ASK = {
    organizationId: "org_1",
    caller: CALLER,
    scope: { type: "team", id: "team_1" },
    permissions: [
      ...permissionsConferred({ role: "ADMIN", scopeType: "TEAM", customPermissions: [] }),
    ],
  };

  /** @scenario "Creating a group with a grant above the caller is refused" */
  it("refuses the group before creating it", async () => {
    const { service, groupRepository, grants, authz } = buildService({
      beyondCaller: ["team:manage"],
    });

    await expect(
      service.createGroup({
        organizationId: "org_1",
        name: "Escalators",
        memberIds: ["manager_1"],
        grants: [TEAM_ADMIN],
        caller: CALLER,
        actor: ACTOR,
      }),
    ).rejects.toMatchObject({
      code: "grant_exceeds_caller_permissions",
      meta: { missingPermissions: ["team:manage"] },
    });
    expect(authz.findPermissionsBeyondCaller).toHaveBeenCalledWith(TEAM_ADMIN_ASK);
    expect(groupRepository.create).not.toHaveBeenCalled();
    expect(grants.attachBindings).not.toHaveBeenCalled();
  });

  /** @scenario "Adding a grant to a group above the caller is refused" */
  it("forwards its caller, and authz's refusal stands", async () => {
    // No write of its own precedes the grant, so the door leaves the check to authz's central one.
    const { service, grants } = buildService({
      grantsFailure: new GrantExceedsCallerPermissionsError(["team:manage"]),
    });

    await expect(
      service.addGroupGrant({
        organizationId: "org_1",
        groupId: "group_1",
        grant: TEAM_ADMIN,
        caller: CALLER,
        actor: ACTOR,
      }),
    ).rejects.toMatchObject({ code: "grant_exceeds_caller_permissions" });
    expect(grants.attachBindings).toHaveBeenCalledWith(expect.objectContaining({ caller: CALLER }));
  });

  /** @scenario "Editing a group to add a grant above the caller is refused before any edit" */
  it("refuses the edit before revoking or editing anything", async () => {
    const { service, groupRepository, grants } = buildService({ beyondCaller: ["team:manage"] });

    await expect(
      service.applyGroupEdits({
        organizationId: "org_1",
        groupId: "group_1",
        rename: { name: "Renamed" },
        grantIdsToRevoke: [],
        grantsToCreate: [TEAM_ADMIN],
        memberUserIdsToAdd: [],
        memberUserIdsToRemove: [],
        caller: CALLER,
        actor: ACTOR,
      }),
    ).rejects.toMatchObject({ code: "grant_exceeds_caller_permissions" });
    expect(grants.revokeBindings).not.toHaveBeenCalled();
    expect(groupRepository.applyEdits).not.toHaveBeenCalled();
  });

  /** @scenario "Adding a member to a group whose grants exceed the caller is refused" */
  it("refuses a new member of a group holding more than the caller", async () => {
    const { service, groupRepository, authz } = buildService({ beyondCaller: ["team:manage"] });
    authz.listGroupBindings.mockResolvedValue([
      {
        id: "binding_admin",
        groupId: "group_1",
        role: "ADMIN",
        customRoleId: null,
        customRole: null,
        scopeType: "TEAM",
        scopeId: "team_1",
      },
    ]);

    await expect(
      service.addGroupMember({
        organizationId: "org_1",
        groupId: "group_1",
        userId: "manager_1",
        caller: CALLER,
      }),
    ).rejects.toMatchObject({ code: "grant_exceeds_caller_permissions" });
    await expect(
      service.applyGroupEdits({
        organizationId: "org_1",
        groupId: "group_1",
        rename: null,
        grantIdsToRevoke: [],
        grantsToCreate: [],
        memberUserIdsToAdd: ["manager_1"],
        memberUserIdsToRemove: [],
        caller: CALLER,
        actor: ACTOR,
      }),
    ).rejects.toMatchObject({ code: "grant_exceeds_caller_permissions" });
    expect(authz.findPermissionsBeyondCaller).toHaveBeenCalledWith(TEAM_ADMIN_ASK);
    expect(groupRepository.addMember).not.toHaveBeenCalled();
    expect(groupRepository.applyEdits).not.toHaveBeenCalled();
  });
});
