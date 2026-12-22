/**
 * The projects a card's editor offers a member: live ones the member holds `analytics:view` on.
 * @see modules/dashboard/specs/dashboards-v2.feature AC207
 * @see specs/lwql/query-params.feature
 * @vitest-environment node
 */
import type { OrganizationRole } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
import { PROJECT_KIND, type ProjectApi, type ProjectIdentity } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { LangWatchQLReadableProjectsService } from "../langwatch-ql-readable-projects.service.ts";

const NAMES = { a: "Alpha", b: "Beta", c: "Gamma" } as const;

function serviceFor({
  live,
  readable,
  rows = {},
  organizationRole = null,
  managesOrganization = false,
  outage,
  adminAsks = [],
}: {
  live: readonly string[];
  readable: readonly string[];
  /** What a project's row says beyond its name, by id: whose it is, or its kind. */
  rows?: Readonly<Record<string, Partial<ProjectIdentity>>>;
  organizationRole?: OrganizationRole | null;
  /** Whether authz says the member holds `organization:manage` on the organization. */
  managesOrganization?: boolean;
  /** What that question fails with, when authz is out. */
  outage?: Error;
  /** Collects each permission that question was asked for. */
  adminAsks?: string[];
}) {
  return LangWatchQLReadableProjectsService.create({
    authz: createApiFixture<AuthzApi>({
      canBatchByIds: ({ projects }) =>
        Promise.resolve({
          teams: new Map(),
          projects: new Map(
            projects.map(({ projectId }) => [projectId, readable.includes(projectId)]),
          ),
          organizationRole,
        }),
      checkByIds: ({ permission }) => {
        adminAsks.push(permission);
        return outage
          ? Promise.reject(outage)
          : Promise.resolve({ allowed: managesOrganization, organizationRole });
      },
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
  const everything = { live: ["a", "b", "c", "d"], readable: ["a", "b", "c", "d"] };
  const idsOf = (projects: readonly { id: string }[]) => projects.map(({ id }) => id);

  /** @scenario "QP09d A member's personal project is read only by its owner and by an organization admin" */
  it("offers their own and the shared one, never another member's or an ownerless one", async () => {
    const service = serviceFor({ ...everything, rows });

    expect(idsOf(await service.listFor({ projectId: "c", userId: "user-1" }))).toEqual(["a", "c"]);
  });

  /** @scenario "QP09d A member's personal project is read only by its owner and by an organization admin" */
  it('reads the same list for "all"', async () => {
    const service = serviceFor({ ...everything, rows });

    expect(await service.allIdsFor({ projectId: "c", userId: "user-1" })).toEqual(["a", "c"]);
    expect(await service.allIdsFor({ projectId: "c", userId: "user-2" })).toEqual(["b", "c"]);
  });

  /** @scenario "QP09d A member's personal project is read only by its owner and by an organization admin" */
  it.each([
    ["by role", { organizationRole: "ADMIN" }, []],
    [
      "through a group",
      { organizationRole: "MEMBER", managesOrganization: true },
      ["organization:manage"],
    ],
  ] as const)(
    'offers an organization admin %s every one, in the editor and for "all"',
    async (_how, admin, asks) => {
      const adminAsks: string[] = [];
      const service = serviceFor({ ...everything, rows, ...admin, adminAsks });
      const asked = { projectId: "c", userId: "user-1" };

      expect(idsOf(await service.listFor(asked))).toEqual(["a", "b", "c", "d"]);
      expect(adminAsks).toEqual(asks);
      expect(await service.allIdsFor(asked)).toEqual(["a", "b", "c", "d"]);
    },
  );

  /** @scenario "QP09d A member's personal project is read only by its owner and by an organization admin" */
  it("asks nothing more when only shared and own projects are there", async () => {
    const adminAsks: string[] = [];
    const service = serviceFor({ live: ["a", "c"], readable: ["a", "c"], rows, adminAsks });

    expect(await service.allIdsFor({ projectId: "c", userId: "user-1" })).toEqual(["a", "c"]);
    expect(adminAsks).toEqual([]);
  });

  /** @scenario "QP09f An outage while asking whether the person is an organization admin fails the run" */
  it("lets an authz outage propagate instead of answering a shorter list", async () => {
    const outage = new Error("authz unavailable");
    const service = serviceFor({ ...everything, rows, outage });
    const asked = { projectId: "c", userId: "user-1" };

    await expect(service.listFor(asked)).rejects.toBe(outage);
    await expect(service.allIdsFor(asked)).rejects.toBe(outage);
  });

  /** @scenario "QP09d A member's personal project is read only by its owner and by an organization admin" */
  it("offers an aggregate's card its members, which it reads by grant", async () => {
    const service = serviceFor({
      ...everything,
      rows: { ...rows, c: { kind: PROJECT_KIND.AGGREGATE } },
    });

    expect(idsOf(await service.listFor({ projectId: "c", userId: "user-1" }))).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
  });
});
