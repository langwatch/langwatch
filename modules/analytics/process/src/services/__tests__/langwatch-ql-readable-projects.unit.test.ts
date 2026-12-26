/**
 * The projects a card's editor offers a member: live ones the member holds `analytics:view` on.
 * @see modules/dashboard/specs/dashboards-v2.feature AC207
 * @see specs/lwql/query-params.feature
 * @vitest-environment node
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { ProjectApi, ProjectIdentity } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { LangWatchQLReadableProjectsService } from "../langwatch-ql-readable-projects.service.ts";

const NAMES = { a: "Alpha", b: "Beta", c: "Gamma" } as const;

function serviceFor({
  live,
  readable,
  rows = {},
  outage,
}: {
  live: readonly string[];
  readable: readonly string[];
  /** What a project's row says beyond its name, by id. */
  rows?: Readonly<Record<string, Partial<ProjectIdentity>>>;
  /** What the question who may read fails with, when authz is out. */
  outage?: Error;
}) {
  return LangWatchQLReadableProjectsService.create({
    authz: createApiFixture<AuthzApi>({
      canBatchByIds: ({ projects }) =>
        outage
          ? Promise.reject(outage)
          : Promise.resolve({
              teams: new Map(),
              projects: new Map(
                projects.map(({ projectId }) => [projectId, readable.includes(projectId)]),
              ),
              organizationRole: null,
            }),
    }),
    projects: createApiFixture<ProjectApi>({
      findOrganizationId: () => Promise.resolve("org-1"),
      findLiveNonGovernanceIdsByOrganization: () => Promise.resolve([...live]),
      listNamesByIds: ({ projectIds }) =>
        Promise.resolve(
          projectIds.map((id) => ({
            id,
            name: NAMES[id as keyof typeof NAMES],
            teamId: `team-${id}`,
            isPersonal: false,
            ownerUserId: null,
            ...rows[id],
          })) as never,
        ),
    }),
  });
}

describe("given a member who reads Alpha and Beta, not Gamma, and an archived Delta", () => {
  /** @scenario "AC207 Project: the editor offers only the projects the member can read" */
  it("lists Alpha and Beta, never Gamma and never the archived one", async () => {
    const service = serviceFor({ live: ["a", "b", "c"], readable: ["a", "b", "d"] });

    expect(await service.listFor({ projectId: "a", userId: "user-1" })).toEqual([
      { id: "a", name: "Alpha" },
      { id: "b", name: "Beta" },
    ]);
  });

  /** @scenario "A widget is never put on a combined project" */
  it("lists a combined project an admin reads as one, so a screen can leave it out", async () => {
    const rows = { a: { kind: "application" }, b: { kind: "aggregate" } };
    const service = serviceFor({ live: ["a", "b"], readable: ["a", "b"], rows });

    expect(await service.listFor({ projectId: "a", userId: "admin-1" })).toEqual([
      { id: "a", name: "Alpha", kind: "application" },
      { id: "b", name: "Beta", kind: "aggregate" },
    ]);
  });

  it("lists nothing for a project that sits in no organization", async () => {
    const service = LangWatchQLReadableProjectsService.create({
      authz: createApiFixture<AuthzApi>({}),
      projects: createApiFixture<ProjectApi>({
        findOrganizationId: () => Promise.resolve(undefined),
      }),
    });

    expect(await service.listFor({ projectId: "x", userId: "user-1" })).toEqual([]);
  });
});

describe("given an organization with several projects", () => {
  it("asks for project answers only, never for team answers", async () => {
    const asked: Pick<Parameters<AuthzApi["canBatchByIds"]>[0], "teams" | "projects">[] = [];
    const service = LangWatchQLReadableProjectsService.create({
      authz: createApiFixture<AuthzApi>({
        canBatchByIds: ({ teams, projects }) => {
          asked.push({ teams, projects });
          return Promise.resolve({ teams: new Map(), projects: new Map(), organizationRole: null });
        },
      }),
      projects: createApiFixture<ProjectApi>({
        findOrganizationId: () => Promise.resolve("org-1"),
        findLiveNonGovernanceIdsByOrganization: () => Promise.resolve(["a", "b"]),
        listNamesByIds: ({ projectIds }) =>
          Promise.resolve(
            projectIds.map((id) => ({ id, name: id, teamId: `team-${id}` })) as never,
          ),
      }),
    });

    await service.listFor({ projectId: "a", userId: "user-1" });

    expect(asked).toEqual([
      {
        teams: [],
        projects: [
          { projectId: "a", teamId: "team-a" },
          { projectId: "b", teamId: "team-b" },
        ],
      },
    ]);
  });
});

describe('given a member who asks for "all"', () => {
  /** @scenario "QP03f projects accepts the word all for every project the caller can read" */
  it("gets the projects they read, in id order, and never one they cannot", async () => {
    const service = serviceFor({ live: ["c", "b", "a"], readable: ["b", "a"] });

    expect(await service.allIdsFor({ projectId: "a", userId: "user-1" })).toEqual(["a", "b"]);
  });

  /** @scenario "QP03h The word all that resolves to no project, or to more than the cap, is refused" */
  it("is refused with the id-free not-found answer when they read none", async () => {
    const service = serviceFor({ live: ["a"], readable: [] });

    await expect(service.allIdsFor({ projectId: "a", userId: "user-1" })).rejects.toMatchObject({
      code: "project_not_found",
    });
  });

  /** @scenario "QP03h The word all that resolves to no project, or to more than the cap, is refused" */
  it("is refused when they read more projects than a member's list may hold", async () => {
    const live = Array.from({ length: 101 }, (_, index) => `p${index}`);
    const service = serviceFor({ live, readable: live });

    await expect(service.allIdsFor({ projectId: "p0", userId: "user-1" })).rejects.toMatchObject({
      httpStatus: 422,
    });
  });
});

describe("given personal projects of several members", () => {
  const rows = {
    a: { isPersonal: true, ownerUserId: "user-1" },
    b: { isPersonal: true, ownerUserId: "user-2" },
    d: { isPersonal: true, ownerUserId: null },
  };
  const live = ["a", "b", "c", "d"];
  const asked = { projectId: "c", userId: "user-1" };
  const idsOf = (projects: readonly { id: string }[]) => projects.map(({ id }) => id);

  /** @scenario "QP09d With overseer access on, an overseer reads a member's personal project" */
  /** @scenario "QP09g With overseer access off, a personal project is read by its owner alone" */
  it.each([
    { what: "their own and the shared one", readable: ["a", "c"] },
    { what: "one with no owner too", readable: ["a", "c", "d"] },
    { what: "every one of them", readable: ["a", "b", "c", "d"] },
  ])('offers what authz lets them read, $what, in the editor and for "all"', async (each) => {
    const { readable } = each;
    const service = serviceFor({ live, readable, rows });

    expect(idsOf(await service.listFor(asked))).toEqual(readable);
    expect(await service.allIdsFor(asked)).toEqual(readable);
  });

  /** @scenario "QP09f An outage while asking who may read fails the run" */
  it("lets an authz outage propagate instead of answering a shorter list", async () => {
    const outage = new Error("authz unavailable");
    const service = serviceFor({ live, readable: live, rows, outage });

    await expect(service.listFor(asked)).rejects.toBe(outage);
    await expect(service.allIdsFor(asked)).rejects.toBe(outage);
  });
});
