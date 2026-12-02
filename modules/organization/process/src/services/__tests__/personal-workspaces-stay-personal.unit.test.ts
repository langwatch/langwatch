import type { AuthzApi } from "@langwatch/authz-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { MemoryGroupRepository } from "../../repositories/memory/memory.group.repository.ts";
import { MemoryOrganizationDatabase } from "../../repositories/memory/memory.organization.database.ts";
import { MemoryTeamRepository } from "../../repositories/memory/memory.team.repository.ts";
import { OrganizationTeamAccessService } from "../organization-team-access.service.ts";
import { OrganizationTeamMembersService } from "../organization-team-members.service.ts";
import type { TeamIdentity } from "../team-identity.service.ts";

const organizationId = "org_1";

async function organizationWith(input: {
  sharedTeams: string[];
  personalOwners: string[];
}): Promise<{ memory: MemoryOrganizationDatabase; teams: MemoryTeamRepository }> {
  const memory = MemoryOrganizationDatabase.create();
  const teams = MemoryTeamRepository.create({ memory });
  for (const name of input.sharedTeams) {
    await teams.create({ teamId: `team_${name}`, name, slug: name, organizationId });
  }
  const now = nowInstant();
  for (const owner of input.personalOwners) {
    memory.teams.set(`personal_${owner}`, {
      id: `personal_${owner}`,
      name: `${owner}'s Workspace`,
      slug: `${owner}-workspace`,
      organizationId,
      isPersonal: true,
      ownerUserId: owner,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
    });
  }
  return { memory, teams };
}

describe("personal workspaces in the organization's settings", () => {
  describe("given a shared team and a member's personal workspace", () => {
    describe("when the team access list is read", () => {
      /** @scenario The team access list an administrator manages leaves personal workspaces out */
      it("lists only the shared team", async () => {
        const { memory, teams } = await organizationWith({
          sharedTeams: ["support"],
          personalOwners: ["ana"],
        });
        const service = OrganizationTeamAccessService.create({
          authz: createApiFixture<AuthzApi>({ listScopeBindings: async () => [] }),
          groups: MemoryGroupRepository.create({ memory }),
          teams,
        });

        const access = await service.listTeamAccess({ organizationId, projects: [] });

        expect(access.map((team) => team.id)).toEqual(["team_support"]);
      });
    });
  });

  describe("given two shared teams and three personal workspaces", () => {
    describe("when its live teams are counted", () => {
      /** @scenario Teams are counted apart from personal workspaces */
      it("counts the shared teams and the personal workspaces apart", async () => {
        const { teams } = await organizationWith({
          sharedTeams: ["support", "platform"],
          personalOwners: ["ana", "ben", "chen"],
        });

        await expect(teams.countActive({ organizationId })).resolves.toEqual({
          shared: 2,
          personal: 3,
        });
      });
    });
  });

  describe("given a shared team and personal workspaces for two members", () => {
    describe("when one of them, an administrator, lists the teams with their members", () => {
      /** @scenario An administrator's teams with members hold their own personal workspace only */
      it("lists the shared team and their own workspace, never the other member's", async () => {
        const { memory, teams } = await organizationWith({
          sharedTeams: ["support"],
          personalOwners: ["ana", "ben"],
        });
        const authz = createApiFixture<AuthzApi>({ listTeamMemberBindings: async () => new Map() });
        const service = OrganizationTeamMembersService.create({
          authz,
          grants: authz,
          groups: MemoryGroupRepository.create({ memory }),
          teams,
          teamIdentities: createApiFixture<TeamIdentity>({}),
          createTeam: () => Promise.reject(new Error("no team is created here")),
          assertTeamNameFree: () => Promise.resolve(),
        });

        const listed = await service.listTeamsWithMembers({
          organizationId,
          callerUserId: "ana",
          callerCanManage: true,
        });

        expect(listed.map((team) => team.id).toSorted()).toEqual(["personal_ana", "team_support"]);
      });
    });
  });
});

describe("personal workspaces on the management API's team list", () => {
  describe("given a shared team and personal workspaces for two members", () => {
    /** @scenario The management API's team list keeps other members' personal workspaces out */
    it("lists a member's own workspace and never another member's", async () => {
      const { teams } = await organizationWith({
        sharedTeams: ["support"],
        personalOwners: ["ana", "ben"],
      });

      const page = await teams.listPage({
        organizationId,
        page: 1,
        limit: 10,
        personalTeamsOf: { userId: "ana" },
      });

      expect(page.data.map((team) => team.id).toSorted()).toEqual(["personal_ana", "team_support"]);
      expect(page.pagination.total).toBe(2);
    });

    /** @scenario The management API's team list keeps other members' personal workspaces out */
    it("lists only the shared team for a service key", async () => {
      const { teams } = await organizationWith({
        sharedTeams: ["support"],
        personalOwners: ["ana", "ben"],
      });

      const page = await teams.listPage({
        organizationId,
        page: 1,
        limit: 10,
        personalTeamsOf: { userId: null },
      });

      expect(page.data.map((team) => team.id)).toEqual(["team_support"]);
    });
  });
});
