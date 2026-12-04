import { PROJECT_KIND } from "@langwatch/project-contract";
import { describe, expect, it } from "vitest";

import { MemoryProjectDatabase } from "../memory.project.database.ts";
import { MemoryProjectRepository } from "../memory.project.repository.ts";

const at = new Date("2026-09-01T00:00:00.000Z");

function team(id: string, organizationId: string) {
  return {
    id,
    name: id,
    slug: id,
    organizationId,
    createdAt: at,
    updatedAt: at,
    archivedAt: null,
    isPersonal: false,
    ownerUserId: null,
    departmentId: null,
  };
}

/**
 * org_1 holds project_a, project_b (archived), project_c and a governance project;
 * org_2 holds project_x.
 */
async function seeded() {
  const memory = MemoryProjectDatabase.create();
  memory.putTeam(team("team_1", "org_1"));
  memory.putTeam(team("team_2", "org_2"));
  const repository = MemoryProjectRepository.create({ memory });
  const make = (id: string, teamId: string) =>
    repository.create({
      id,
      name: id,
      slug: id,
      apiKey: `sk-lw-${id}`,
      teamId,
      language: "python",
      framework: "openai",
    });
  await make("project_c", "team_1");
  await make("project_a", "team_1");
  const archived = await make("project_b", "team_1");
  memory.putProject({ ...archived, archivedAt: at });
  const governance = await make("project_governance", "team_1");
  memory.putProject({ ...governance, kind: PROJECT_KIND.INTERNAL_GOVERNANCE });
  await make("project_x", "team_2");
  return repository;
}

describe("MemoryProjectRepository.findLwqlKeysByOrganization", () => {
  describe("given an organisation with an archived project and a governance project", () => {
    /** @scenario A reconcile inserts every live project's missing row and deletes nothing */
    it("lists live projects and the governance project in id order, one organisation only", async () => {
      const repository = await seeded();

      expect(
        await repository.findLwqlKeysByOrganization({ organizationId: "org_1", limit: 10 }),
      ).toEqual([
        { id: "project_a", lwqlKey: "lwql-project_a" },
        { id: "project_c", lwqlKey: "lwql-project_c" },
        { id: "project_governance", lwqlKey: "lwql-project_governance" },
      ]);
    });

    /** @scenario A project archived while its organisation's projects are paged is never skipped */
    it("continues strictly after the cursor and stops at the limit", async () => {
      const repository = await seeded();

      expect(
        await repository.findLwqlKeysByOrganization({
          organizationId: "org_1",
          afterId: "project_a",
          limit: 1,
        }),
      ).toEqual([{ id: "project_c", lwqlKey: "lwql-project_c" }]);
    });
  });
});

describe("MemoryProjectRepository.findOrganizationIds", () => {
  describe("given live, archived, foreign and unknown project ids", () => {
    /** @scenario A foreign project is found however many of the organisation's own archived projects the key map holds */
    it("names each existing project's organisation, archived included, and leaves the unknown out", async () => {
      const repository = await seeded();

      const owners = await repository.findOrganizationIds({
        projectIds: ["project_a", "project_b", "project_x", "project_missing"],
      });

      expect(owners).toEqual([
        { id: "project_a", organizationId: "org_1" },
        { id: "project_b", organizationId: "org_1" },
        { id: "project_x", organizationId: "org_2" },
      ]);
    });
  });
});
