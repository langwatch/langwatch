import {
  LWQL_MAX_MEMBER_PROJECTS,
  LWQL_MAX_WIDGET_PROJECTS,
} from "@langwatch/analytics-contract/langwatch-ql-limits";
import { type OrganizationRole, sealAuthorization } from "@langwatch/authorization";
import type { AuthzApi, AuthzPersonalProjectLooksInput } from "@langwatch/authz-contract";
import {
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type DataPrivacyApi,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import { PROJECT_KIND, type Project, type ProjectApi } from "@langwatch/project-contract";
/**
 * The query door's scope: which projects one API key reads, and what it sees of them.
 * @see specs/lwql/api.feature
 * @vitest-environment node
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { LWQL_TENANT_CAPABILITY_MAX_PROJECTS } from "../langwatch-ql-capability.service.ts";
import { LangWatchQLQueryScopeService } from "../langwatch-ql-query-scope.service.ts";
import { project } from "./project.fixture.ts";

const ORGANIZATION_ID = "org-1";
const KEY = {
  kind: "apiKey",
  apiKeyId: "key-1",
  userId: "user-1",
  organizationId: ORGANIZATION_ID,
} as const;

/** A key's id names its user, so the fake authz knows whose key asks; `NO_USER` has none. */
const KEY_OF = "key-of-";
const NO_USER = "nobody";
const keyOf = (userId: string | null) => ({
  ...KEY,
  apiKeyId: `${KEY_OF}${userId ?? NO_USER}`,
  userId,
});

const INPUT_HIDDEN_FROM_THE_PUBLIC: ResolvedDataPrivacy = {
  ...PLATFORM_DEFAULT_DATA_PRIVACY,
  categories: {
    ...PLATFORM_DEFAULT_DATA_PRIVACY.categories,
    input: {
      disposition: "restrict",
      audience: {
        allMembers: true,
        admins: false,
        members: false,
        viewers: false,
        projectOwner: false,
        groupIds: [],
        apiKeyIds: [],
      },
    },
  },
};

/**
 * An organization of projects, the key's grants per project and permission, and each project's
 * data-privacy policy. Every answer the service asks for is one of these.
 */
function scopeOver(input: {
  projects: readonly Project[];
  grants: Readonly<Record<string, readonly string[]>>;
  /** What authz answers per project, when it is not just the grants. */
  decisions?: Readonly<Record<string, boolean>>;
  privacy?: Readonly<Record<string, ResolvedDataPrivacy>>;
  /** Reshapes the rows the project read answers, e.g. to repeat one as an unstable page would. */
  rows?: (data: Project[]) => Project[];
  /** The organization of a project that is not in the default one. */
  orgs?: Readonly<Record<string, string>>;
  /** Each person's organization role as authz answers it, by user id; absent is none. */
  roles?: Readonly<Record<string, OrganizationRole>>;
  /** Whom authz refuses at a project whatever `grants` says: a person, or whose key asks. */
  isClosedTo?: (asked: { userId: string; projectId: string }) => boolean;
  /** Who looks inside other people's personal projects as an overseer, `NO_USER`'s keys too. */
  lookers?: readonly string[];
  /** What a question about a list of projects fails with, when authz is out. */
  outage?: Error;
}) {
  const orgOf = (id: string) => input.orgs?.[id] ?? ORGANIZATION_ID;
  const isClosedTo = ({ id, projectId }: { id: string; projectId: string }) =>
    input.isClosedTo?.({ userId: id.replace(KEY_OF, ""), projectId }) === true;
  const asked: { projectId: string; permission: string }[] = [];
  /** The single checks authz would have written a look for. */
  const recordingChecks: string[] = [];
  const batches: string[][] = [];
  const lookAsks: Pick<AuthzPersonalProjectLooksInput, "principal" | "projectIds">[] = [];
  const recorded: AuthzPersonalProjectLooksInput[] = [];
  const service = LangWatchQLQueryScopeService.create({
    projects: createApiFixture<ProjectApi>({
      findById: (id) => Promise.resolve(input.projects.find((p) => p.id === id) ?? null),
      findOrganizationId: (id) => Promise.resolve(orgOf(id)),
      listByOrganization: ({ organizationId, page, limit, projectIds }) => {
        const matching = input.projects.filter(
          (p) =>
            organizationId === orgOf(p.id) &&
            !p.archivedAt &&
            // The real read drops governance projects unless asked, so the service need not.
            p.kind !== PROJECT_KIND.INTERNAL_GOVERNANCE &&
            (!projectIds || projectIds.includes(p.id)),
        );
        const data = (input.rows ?? ((rows) => rows))(
          matching.slice((page - 1) * limit, page * limit),
        );
        return Promise.resolve({ data, pagination: { page, limit, total: matching.length } });
      },
    }),
    authz: createApiFixture<AuthzApi>({
      hasApiKeyPermission: ({ apiKeyId, scope, permission, recordsLook }) => {
        asked.push({ projectId: scope.id, permission });
        if (recordsLook !== false) recordingChecks.push(scope.id);
        return Promise.resolve(
          input.grants[scope.id]?.includes(permission) === true &&
            !isClosedTo({ id: apiKeyId, projectId: scope.id }),
        );
      },
      canBatchByIds: ({ principal, projects, permission }) => {
        batches.push(projects.map(({ projectId }) => projectId));
        if (input.outage) return Promise.reject(input.outage);
        return Promise.resolve({
          teams: new Map(),
          // The gate itself is authz's (its own test); this fake only answers what the test sets.
          projects: new Map(
            projects.map(({ projectId }) => [
              projectId,
              input.decisions?.[projectId] ??
                (input.grants[projectId]?.includes(permission) === true &&
                  (principal.type === "anonymous" || !isClosedTo({ id: principal.id, projectId }))),
            ]),
          ),
          organizationRole:
            principal.type === "user" ? (input.roles?.[principal.id] ?? null) : null,
        });
      },
      // As authz answers: an overseer, for the projects their own grants reach.
      findPersonalProjectLooks: ({ principal, permission, organizationId, projectIds }) => {
        lookAsks.push({ principal, projectIds });
        if (input.outage) return Promise.reject(input.outage);
        const userId = principal.type === "anonymous" ? "" : principal.id.replace(KEY_OF, "");
        const isLetIn =
          organizationId === ORGANIZATION_ID && input.lookers?.includes(userId) === true;
        return Promise.resolve(
          new Set(
            projectIds.filter((id) => isLetIn && input.grants[id]?.includes(permission) === true),
          ),
        );
      },
      recordPersonalProjectLooks: (look) => {
        recorded.push(look);
        return Promise.resolve();
      },
      getScope: ({ projectId = "" }) =>
        Promise.resolve({
          type: "project",
          id: projectId,
          teamId: `team-${projectId}`,
          organizationId: ORGANIZATION_ID,
        }),
      can: ({ scope, permission, recordsLook }) => {
        const projectId = scope.type === "project" ? scope.id : "";
        // As authz answers: a question about the organization is about no personal project.
        if (scope.type !== "organization" && recordsLook !== false) recordingChecks.push(projectId);
        return Promise.resolve(input.grants[projectId]?.includes(permission) === true);
      },
      hasPermission: ({ projectId = "", permission, recordsLook }) => {
        if (recordsLook !== false) recordingChecks.push(projectId);
        return Promise.resolve(input.grants[projectId]?.includes(permission) === true);
      },
      canBatchPermissionsByIds: ({ permissions, projects }) =>
        Promise.resolve({
          organizationRole: null,
          byPermission: new Map(
            permissions.map((permission) => [
              permission,
              {
                teams: new Map(),
                projects: new Map(
                  projects.map(({ projectId }) => [
                    projectId,
                    input.grants[projectId]?.includes(permission) === true,
                  ]),
                ),
              },
            ]),
          ),
        }),
    }),
    dataPrivacy: createApiFixture<DataPrivacyApi>({
      getResolvedForProject: ({ projectId }) =>
        Promise.resolve(input.privacy?.[projectId] ?? PLATFORM_DEFAULT_DATA_PRIVACY),
    }),
  });

  return { service, asked, batches, lookAsks, recorded, recordingChecks };
}

describe("given an API key that reaches several projects of its organization", () => {
  /** @scenario "The readable project set is every project the key grants analytics:view on" */
  it("reads exactly the projects it holds analytics:view on", async () => {
    const { service } = scopeOver({
      projects: [project("a"), project("b"), project("c")],
      grants: { a: ["analytics:view", "cost:view"], b: ["cost:view"], c: ["analytics:view"] },
    });

    const scope = await service.resolve({ reach: KEY });

    expect(scope.projects).toEqual([
      { id: "a", lwqlKey: "lwql-a" },
      { id: "c", lwqlKey: "lwql-c" },
    ]);
  });

  it("never reads the organization's internal governance project", async () => {
    const { service } = scopeOver({
      projects: [project("a"), project("gov", { kind: "internal_governance" })],
      grants: { a: ["analytics:view"], gov: ["analytics:view"] },
    });

    const scope = await service.resolve({ reach: KEY });

    expect(scope.projects.map((p) => p.id)).toEqual(["a"]);
  });

  it("reads exactly one project when the key can read a single one", async () => {
    const { service } = scopeOver({
      projects: [project("a"), project("b")],
      grants: { b: ["analytics:view"] },
    });

    const scope = await service.resolve({ reach: KEY });

    expect(scope.projects).toEqual([{ id: "b", lwqlKey: "lwql-b" }]);
  });

  it("asks no grant at all for an organization with no projects", async () => {
    const { service, asked } = scopeOver({ projects: [], grants: {} });

    const scope = await service.resolve({ reach: KEY });

    expect(scope.projects).toEqual([]);
    expect(asked).toEqual([]);
  });

  /** @scenario "The query door resolves any key to its readable-project scope" */
  it("resolves a key holding the permission nowhere to an empty scope that offers no content", async () => {
    const { service } = scopeOver({ projects: [project("a")], grants: {} });

    await expect(service.resolve({ reach: KEY })).resolves.toEqual({
      projects: [],
      protections: {
        canSeeCosts: false,
        canSeeCapturedInput: false,
        canSeeCapturedOutput: false,
        contentCategories: { tools: { canSee: false }, restricted: { canSee: false } },
        catalogue: { permissions: [] },
      },
    });
  });

  /** @scenario "The query door redacts content to the strictest protection across the readable set" */
  it("offers a content category only when every readable project grants it", async () => {
    const { service } = scopeOver({
      projects: [project("a"), project("b")],
      grants: { a: ["analytics:view", "cost:view"], b: ["analytics:view", "cost:view"] },
      privacy: { b: INPUT_HIDDEN_FROM_THE_PUBLIC },
    });

    const scope = await service.resolve({ reach: KEY });

    expect(scope.protections).toEqual({
      canSeeCosts: true,
      canSeeCapturedInput: false,
      canSeeCapturedOutput: true,
      contentCategories: { tools: { canSee: true }, restricted: { canSee: true } },
      catalogue: { permissions: ["analytics:view", "cost:view"] },
    });
  });
});

describe("given a legacy project key", () => {
  /** @scenario "The query door resolves any key to its readable-project scope" */
  it("reads exactly its own project and asks no grant of the key", async () => {
    const { service, asked } = scopeOver({ projects: [project("a"), project("b")], grants: {} });

    const scope = await service.resolve({ reach: { kind: "project", projectId: "a" } });

    expect(scope.projects).toEqual([{ id: "a", lwqlKey: "lwql-a" }]);
    expect(scope.protections.canSeeCosts).toBe(true);
    expect(asked).toEqual([]);
  });

  it("refuses by code when its project no longer exists", async () => {
    const { service } = scopeOver({ projects: [], grants: {} });

    await expect(
      service.resolve({ reach: { kind: "project", projectId: "gone" } }),
    ).rejects.toMatchObject({ code: "project_not_found" });
  });
});

describe("given a run that names one project", () => {
  describe("when the key reads that project among others", () => {
    /** @scenario "A run naming a project reads only that project, under its own protections" */
    it("reads that project alone and redacts by its protections only", async () => {
      const { service, asked } = scopeOver({
        projects: [project("a"), project("b")],
        grants: { a: ["analytics:view", "cost:view"], b: ["analytics:view", "cost:view"] },
        privacy: { b: INPUT_HIDDEN_FROM_THE_PUBLIC },
      });

      const scope = await service.resolve({ reach: KEY, projects: ["a"] });

      expect(scope.projects).toEqual([{ id: "a", lwqlKey: "lwql-a" }]);
      expect(scope.protections.canSeeCapturedInput).toBe(true);
      expect(scope.protections.canSeeCosts).toBe(true);
      expect(asked.some(({ projectId }) => projectId === "b")).toBe(false);
    });
  });

  describe("when no project is named", () => {
    /** @scenario "A run naming no project keeps the key's whole readable scope" */
    it("spans every readable project, the strictest protection across them", async () => {
      const { service } = scopeOver({
        projects: [project("a"), project("b")],
        grants: { a: ["analytics:view"], b: ["analytics:view"] },
        privacy: { b: INPUT_HIDDEN_FROM_THE_PUBLIC },
      });

      const scope = await service.resolve({ reach: KEY });

      expect(scope.projects.map((p) => p.id)).toEqual(["a", "b"]);
      expect(scope.protections.canSeeCapturedInput).toBe(false);
    });
  });

  describe("when the key cannot read the named project", () => {
    /** @scenario "A run naming a project the key cannot read is refused as not found" */
    it("refuses a project of its organization it lacks analytics:view on", async () => {
      const { service } = scopeOver({
        projects: [project("a"), project("b")],
        grants: { a: ["analytics:view"], b: ["cost:view"] },
      });

      await expect(service.resolve({ reach: KEY, projects: ["b"] })).rejects.toMatchObject({
        code: "project_not_found",
      });
    });

    /** @scenario "AC210c Compatibility: a write naming a project that does not exist, lies in another organization or cannot be read is refused alike" */
    it("refuses the same project when asked whether a write may store it", async () => {
      const { service } = scopeOver({
        projects: [project("a"), project("b")],
        grants: { a: ["analytics:view"], b: ["cost:view"] },
      });

      await expect(
        service.assertReadableByKey({ reach: KEY, projectIds: ["a"] }),
      ).resolves.toBeUndefined();
      await expect(
        service.assertReadableByKey({ reach: KEY, projectIds: ["a", "b"] }),
      ).rejects.toMatchObject({ code: "project_not_found" });
    });

    it("refuses a widget union over the widget cap", async () => {
      const { service } = scopeOver({ projects: [project("a")], grants: {} });
      const ids = Array.from({ length: LWQL_MAX_WIDGET_PROJECTS + 1 }, (_, index) => `p${index}`);

      await expect(service.assertReadableByKey({ reach: KEY, projectIds: ids })).rejects.toThrow(
        `Name at most ${LWQL_MAX_WIDGET_PROJECTS} projects.`,
      );
    });

    it("refuses a project outside its organization exactly like one that does not exist", async () => {
      const { service } = scopeOver({
        projects: [project("a")],
        grants: { a: ["analytics:view"] },
      });
      const otherOrganization = service.resolve({
        reach: { ...KEY, organizationId: "org-2" },
        projects: ["a"],
      });
      const missing = service.resolve({ reach: KEY, projects: ["nope"] });

      await expect(otherOrganization).rejects.toMatchObject({ code: "project_not_found" });
      await expect(missing).rejects.toMatchObject({ code: "project_not_found" });
    });

    it("refuses the organization's internal governance project", async () => {
      const { service } = scopeOver({
        projects: [project("gov", { kind: "internal_governance" })],
        grants: { gov: ["analytics:view"] },
      });

      await expect(service.resolve({ reach: KEY, projects: ["gov"] })).rejects.toMatchObject({
        code: "project_not_found",
      });
    });
  });

  describe("when a legacy project key names a project", () => {
    it("reads its own project when it names it", async () => {
      const { service } = scopeOver({ projects: [project("a")], grants: {} });

      const scope = await service.resolve({
        reach: { kind: "project", projectId: "a" },
        projects: ["a"],
      });

      expect(scope.projects).toEqual([{ id: "a", lwqlKey: "lwql-a" }]);
    });

    /** @scenario "A run naming a project the key cannot read is refused as not found" */
    it("refuses any other project, existing or not", async () => {
      const { service } = scopeOver({ projects: [project("a"), project("b")], grants: {} });

      await expect(
        service.resolve({ reach: { kind: "project", projectId: "a" }, projects: ["b"] }),
      ).rejects.toMatchObject({ code: "project_not_found" });
    });
  });
});

describe("given a run that names projects", () => {
  const PERMITTED = { a: ["analytics:view"], b: ["analytics:view"] };

  /** @scenario "QP03b An organization, team or personal key that names no project is refused with a 422 naming the field" */
  it("refuses an organization key that names none, when the door requires them", async () => {
    const { service } = scopeOver({ projects: [project("a"), project("b")], grants: PERMITTED });

    const refusal = await service
      .resolve({ reach: KEY, requireProjects: true })
      .catch((error: unknown) => error);

    expect(refusal).toMatchObject({
      code: "projects_required",
      httpStatus: 422,
      message: 'Name the projects to query: send `projects`, a list of project ids, or "all"',
    });
  });

  /** @scenario "QP03 A project key reads its own project by default" */
  it("lets a project key read its own project without naming it", async () => {
    const { service } = scopeOver({ projects: [project("a")], grants: {} });

    const scope = await service.resolve({
      reach: { kind: "project", projectId: "a" },
      requireProjects: true,
    });

    expect(scope.projects).toEqual([{ id: "a", lwqlKey: "lwql-a" }]);
  });

  /** @scenario "QP03 A project key reads its own project by default" */
  it("lets a key whose scope is exactly one project read it without naming it", async () => {
    const { service } = scopeOver({
      projects: [project("a"), project("b")],
      grants: { a: ["analytics:view"] },
    });

    const scope = await service.resolve({ reach: KEY, requireProjects: true });

    expect(scope.projects).toEqual([{ id: "a", lwqlKey: "lwql-a" }]);
  });

  describe("when the organization has far more projects than the key reads", () => {
    const BIG = Array.from({ length: 250 }, (_, index) =>
      project(`p${String(index).padStart(3, "0")}`),
    );
    const grantsOn = (ids: readonly string[]) =>
      Object.fromEntries(ids.map((id) => [id, ["analytics:view"]]));

    /** @scenario "QP03 A project key reads its own project by default" */
    it("defaults to the one project it reads, whatever the organization holds", async () => {
      const { service } = scopeOver({ projects: BIG, grants: grantsOn(["p199"]) });

      const scope = await service.resolve({ reach: KEY, requireProjects: true });

      expect(scope.projects.map(({ id }) => id)).toEqual(["p199"]);
    });

    /** @scenario "QP03f projects accepts the word all for every project the caller can read" */
    it('reads the three it holds for "all", counting the cap against those three', async () => {
      const { service } = scopeOver({ projects: BIG, grants: grantsOn(["p007", "p150", "p249"]) });

      const scope = await service.resolveAll({ reach: KEY });

      expect(scope.projects.map(({ id }) => id)).toEqual(["p007", "p150", "p249"]);
    });

    /** @scenario "QP03b An organization, team or personal key that names no project is refused with a 422 naming the field" */
    it("stops asking for grants once two projects settle that it must name them", async () => {
      const { service, asked } = scopeOver({
        projects: BIG,
        grants: grantsOn(BIG.map((p) => p.id)),
      });

      await expect(service.resolve({ reach: KEY, requireProjects: true })).rejects.toMatchObject({
        code: "projects_required",
      });

      expect(asked).toHaveLength(2);
    });

    /** @scenario "QP03j A key that reads no project is told so, not asked to name one" */
    it("says it reads no project, and how to grant one, instead of a bare not found", async () => {
      const { service } = scopeOver({ projects: BIG, grants: {} });

      await expect(service.resolve({ reach: KEY, requireProjects: true })).rejects.toMatchObject({
        code: "projects_unreadable",
        message: expect.stringContaining("reads no project"),
        tips: [expect.stringContaining("grant")],
      });
    });
  });

  describe("when the organization is larger than a run may read", () => {
    const HUGE = Array.from({ length: LWQL_TENANT_CAPABILITY_MAX_PROJECTS + 1 }, (_, index) =>
      project(`h${index}`),
    );

    /** @scenario "QP03h The word all that resolves to no project, or to more than the cap, is refused" */
    it("refuses before any grant is read, saying the organization is too big", async () => {
      const { service, asked } = scopeOver({ projects: HUGE, grants: PERMITTED });

      await expect(service.resolveAll({ reach: KEY })).rejects.toMatchObject({
        httpStatus: 422,
        message: expect.stringContaining("This organization has more than"),
      });

      expect(asked).toEqual([]);
    });

    /** @scenario "QP03h The word all that resolves to no project, or to more than the cap, is refused" */
    it("refuses a named list longer than the cap up front", async () => {
      const { service, asked } = scopeOver({ projects: HUGE, grants: PERMITTED });

      await expect(
        service.resolve({ reach: KEY, projects: HUGE.map(({ id }) => id) }),
      ).rejects.toMatchObject({ httpStatus: 422 });

      expect(asked).toEqual([]);
    });
  });

  describe("when a read repeats a project", () => {
    /** @scenario "QP03f projects accepts the word all for every project the caller can read" */
    it("judges and returns each project once, in id order", async () => {
      const { service, asked } = scopeOver({
        projects: [project("b"), project("a")],
        grants: PERMITTED,
        rows: (data) => [...data, ...data],
      });

      const scope = await service.resolveAll({ reach: KEY });

      expect(scope.projects.map(({ id }) => id)).toEqual(["a", "b"]);
      expect(asked.filter(({ projectId }) => projectId === "a")).toHaveLength(1);
    });
  });

  describe('when a statement asks for "all" the key can read', () => {
    /** @scenario "QP03f projects accepts the word all for every project the caller can read" */
    it("reads the projects it holds analytics:view on, in id order, and echoes that same set", async () => {
      const { service } = scopeOver({
        projects: [project("b"), project("a")],
        grants: PERMITTED,
      });

      const scope = await service.resolveAll({ reach: KEY });

      expect(scope.projects.map(({ id }) => id)).toEqual(["a", "b"]);
    });

    /** @scenario "QP03g The word all never reaches a project the caller cannot read, or another organization" */
    it("leaves out a project of its organization it holds no analytics:view on", async () => {
      const { service } = scopeOver({
        projects: [project("a"), project("b"), project("c")],
        grants: { a: ["analytics:view"], b: ["analytics:view"], c: ["cost:view"] },
      });

      const scope = await service.resolveAll({ reach: KEY });

      expect(scope.projects.map(({ id }) => id)).toEqual(["a", "b"]);
    });

    /** @scenario "QP03g The word all never reaches a project the caller cannot read, or another organization" */
    it("never reads a project of another organization, which the key's organization lacks", async () => {
      const { service } = scopeOver({ projects: [project("a")], grants: PERMITTED });

      await expect(
        service.resolveAll({ reach: { ...KEY, organizationId: "org-2" } }),
      ).rejects.toMatchObject({ code: "projects_unreadable" });
    });

    /** @scenario "QP03h The word all that resolves to no project, or to more than the cap, is refused" */
    it("refuses as a key that reads no project, the same as naming nothing", async () => {
      const { service } = scopeOver({ projects: [project("a")], grants: {} });

      await expect(service.resolveAll({ reach: KEY })).rejects.toMatchObject({
        code: "projects_unreadable",
        httpStatus: 422,
      });
    });
  });

  /** @scenario "QP12 A list that names one project twice reads it once, and params keeps the first place" */
  it("reads each named project once, in the order named", async () => {
    const { service } = scopeOver({ projects: [project("a"), project("b")], grants: PERMITTED });

    const scope = await service.resolve({ reach: KEY, projects: ["b", "a", "b"] });

    expect(scope.projects.map(({ id }) => id)).toEqual(["b", "a"]);
  });

  /** @scenario "QP09b The refusal for an unreadable project is byte-identical to the one for a missing project" */
  it("answers an unreadable project and a missing one with the same body, naming neither", async () => {
    const { service } = scopeOver({
      projects: [project("a"), project("c")],
      grants: { a: ["analytics:view"] },
    });
    const bodyOf = async (projects: string[]) => {
      const refusal = await service
        .resolve({ reach: KEY, projects })
        .catch((error: unknown) => error);
      const { code, message, meta, httpStatus } = refusal as Record<string, unknown>;

      return JSON.stringify({ code, message, meta, httpStatus });
    };

    const unreadable = await bodyOf(["a", "c"]);
    const missing = await bodyOf(["a", "z"]);

    expect(unreadable).toBe(missing);
    expect(unreadable).not.toMatch(/"c"|"z"|\bc\b|\bz\b/);
  });

  /** @scenario "QP09 One unreadable project in the list refuses the run" */
  it("refuses the whole run when one named project is unreadable", async () => {
    const { service } = scopeOver({
      projects: [project("a"), project("c")],
      grants: { a: ["analytics:view"] },
    });

    await expect(service.resolve({ reach: KEY, projects: ["a", "c"] })).rejects.toMatchObject({
      code: "project_not_found",
      httpStatus: 404,
    });
  });

  /** @scenario "QP03d A project key naming another project is refused" */
  it("refuses a project key naming a project of its organization that is not its own", async () => {
    const { service } = scopeOver({ projects: [project("a"), project("b")], grants: {} });

    await expect(
      service.resolve({ reach: { kind: "project", projectId: "a" }, projects: ["b"] }),
    ).rejects.toMatchObject({ code: "project_not_found", httpStatus: 404 });
  });
});

describe("given a member's card that names projects", () => {
  const body = (refusal: unknown) => {
    const { code, message, meta, httpStatus } = refusal as Record<string, unknown>;

    return JSON.stringify({ code, message, meta, httpStatus });
  };
  const refusalOf = (run: Promise<unknown>) => run.catch((error: unknown) => error);

  /** @scenario "AC208d Project: a crafted card run naming another organization's project is refused" */
  it("refuses a project the member cannot read, with the body of a missing one", async () => {
    const { service } = scopeOver({
      projects: [project("a"), project("z")],
      grants: { a: ["analytics:view"] },
    });

    const foreign = await refusalOf(
      service.readableByMember({ userId: "user-1", anchorProjectId: "a", projectIds: ["a", "z"] }),
    );
    const missing = await refusalOf(
      service.readableByMember({
        userId: "user-1",
        anchorProjectId: "a",
        projectIds: ["a", "nope"],
      }),
    );

    expect(foreign).toMatchObject({ code: "project_not_found", httpStatus: 404 });
    expect(body(foreign)).toBe(body(missing));
  });

  /** @scenario "AC208d Project: a crafted card run naming another organization's project is refused" */
  it("refuses a project of another organization the member can read, as a missing one", async () => {
    const { service } = scopeOver({
      projects: [project("a"), project("y")],
      grants: { a: ["analytics:view"], y: ["analytics:view"] },
      orgs: { y: "org-y" },
    });

    const foreign = await refusalOf(
      service.readableByMember({ userId: "user-1", anchorProjectId: "a", projectIds: ["a", "y"] }),
    );
    const missing = await refusalOf(
      service.readableByMember({
        userId: "user-1",
        anchorProjectId: "a",
        projectIds: ["a", "nope"],
      }),
    );

    expect(foreign).toMatchObject({ code: "project_not_found", httpStatus: 404 });
    expect(body(foreign)).toBe(body(missing));
  });

  /** @scenario "QP10 A hand-made request naming another organization's project is refused" */
  it("gives the key door and the card door the same body for the same refusal", async () => {
    const { service } = scopeOver({
      projects: [project("a"), project("z")],
      grants: { a: ["analytics:view"] },
    });

    const card = await refusalOf(
      service.readableByMember({ userId: "user-1", anchorProjectId: "a", projectIds: ["z"] }),
    );
    const key = await refusalOf(service.resolve({ reach: KEY, projects: ["z"] }));

    expect(body(card)).toBe(body(key));
  });

  /** @scenario "QP09c Every door gives the same refusal body for the same missing project" */
  it("answers with the code and message alone, naming no project", async () => {
    const { service } = scopeOver({ projects: [project("a")], grants: {} });

    const refusal = await refusalOf(
      service.readableByMember({ userId: "user-1", anchorProjectId: "a", projectIds: ["a"] }),
    );

    expect(JSON.parse(body(refusal))).toEqual({
      code: "project_not_found",
      message: "Project not found",
      meta: {},
      httpStatus: 404,
    });
  });

  /** @scenario "QP10b A deleted or archived project is refused like a missing one" */
  it("refuses a project gone from the live list as it refuses an unknown id", async () => {
    const archived = { ...project("e"), archivedAt: new Date() } as Project;
    const { service } = scopeOver({
      projects: [project("a"), archived],
      grants: { a: ["analytics:view"], e: ["analytics:view"] },
    });

    const gone = await refusalOf(service.resolve({ reach: KEY, projects: ["a", "e"] }));
    const unknown = await refusalOf(service.resolve({ reach: KEY, projects: ["a", "x"] }));

    expect(body(gone)).toBe(body(unknown));
  });

  /** @scenario "QP11 params.dashboard_context_projects is always a subset of the readable set" */
  it("refuses a widget's stored project once its read access is revoked, and reads the rest", async () => {
    const granted = scopeOver({
      projects: [project("a"), project("c")],
      grants: { a: ["analytics:view"], c: ["analytics:view"] },
    });
    const revoked = scopeOver({
      projects: [project("a"), project("c")],
      grants: { a: ["analytics:view"] },
    });

    expect(
      (await granted.service.resolve({ reach: KEY, projects: ["a", "c"] })).projects,
    ).toHaveLength(2);
    await expect(
      revoked.service.resolve({ reach: KEY, projects: ["a", "c"] }),
    ).rejects.toMatchObject({
      code: "project_not_found",
    });
    expect((await revoked.service.resolve({ reach: KEY, projects: ["a"] })).projects).toEqual([
      { id: "a", lwqlKey: "lwql-a" },
    ]);
  });

  /** @scenario "AC207d Project: a project that gets read access later is read without a new save" */
  it("reads a stored project once the member is given access, with no new save", async () => {
    const before = scopeOver({ projects: [project("c")], grants: {} });
    const after = scopeOver({ projects: [project("c")], grants: { c: ["analytics:view"] } });

    await expect(
      before.service.readableByMember({
        userId: "user-1",
        anchorProjectId: "a",
        projectIds: ["c"],
      }),
    ).rejects.toMatchObject({ code: "project_not_found" });
    expect(
      await after.service.readableByMember({
        userId: "user-1",
        anchorProjectId: "a",
        projectIds: ["c"],
      }),
    ).toEqual([{ id: "c", lwqlKey: "lwql-c" }]);
  });

  /** @scenario "AC208c Project: an alert or a scheduled report never reads a project its owner cannot" */
  it("refuses a run as an owner without read access, reading nothing from the project", async () => {
    const { service } = scopeOver({ projects: [project("a"), project("c")], grants: {} });

    await expect(
      service.resolveMemberProjects({ userId: "owner-1", anchorProjectId: "a", projectIds: ["c"] }),
    ).rejects.toMatchObject({ code: "project_not_found", httpStatus: 404 });
  });

  /** @scenario "AC210c Compatibility: a write naming a project that does not exist, lies in another organization or cannot be read is refused alike" */
  it("refuses a missing, a foreign and an unreadable project with one body, wherever it sits in the list", async () => {
    const { service } = scopeOver({
      projects: [project("a"), project("c")],
      grants: { a: ["analytics:view"] },
    });
    const ask = (projectIds: string[]) =>
      refusalOf(service.readableByMember({ userId: "user-1", anchorProjectId: "a", projectIds }));

    // A project of another organization is one the member holds no grant on: same branch.
    const [missing, unreadable, listedLate] = await Promise.all([
      ask(["x"]),
      ask(["c"]),
      ask(["a", "x"]),
    ]);

    expect(body(missing)).toBe(body(unreadable));
    expect(body(missing)).toBe(body(listedLate));
    expect(JSON.parse(body(missing))).toMatchObject({ code: "project_not_found", httpStatus: 404 });
    expect(body(missing)).not.toMatch(/"x"|"c"/);
  });

  it("refuses an archived and a governance project as it refuses a missing one", async () => {
    const archived = project("e", { archivedAt: new Date() });
    const governance = project("g", { kind: "internal_governance" });
    const { service } = scopeOver({
      projects: [project("a"), archived, governance],
      grants: { a: ["analytics:view"], e: ["analytics:view"], g: ["analytics:view"] },
    });
    const ask = (projectIds: string[]) =>
      refusalOf(service.readableByMember({ userId: "user-1", anchorProjectId: "a", projectIds }));

    const missing = body(await ask(["x"]));

    expect(body(await ask(["e"]))).toBe(missing);
    expect(body(await ask(["g"]))).toBe(missing);
  });

  /** @scenario "AC210f Compatibility: a member who is no admin cannot name an aggregate project in a widget" */
  it("sends an aggregate project to authz and refuses it, as a missing one, when authz says no", async () => {
    const { service, batches } = scopeOver({
      projects: [project("a"), project("agg", { kind: "aggregate" as never })],
      grants: { a: ["analytics:view"], agg: ["analytics:view"] },
      decisions: { a: true, agg: false },
    });
    const ask = (projectIds: string[]) =>
      refusalOf(service.readableByMember({ userId: "user-1", anchorProjectId: "a", projectIds }));

    const aggregate = await ask(["a", "agg"]);
    const missing = await ask(["a", "nope"]);

    expect(batches[0]).toContain("agg");
    expect(aggregate).toMatchObject({ code: "project_not_found", httpStatus: 404 });
    expect(body(aggregate)).toBe(body(missing));
  });

  it("accepts a widget's union of ids above a run's cap, and refuses one above the union cap", async () => {
    const many = Array.from({ length: 120 }, (_, index) => project(`p${index}`));
    const grants = Object.fromEntries(many.map(({ id }) => [id, ["analytics:view"]]));
    const { service } = scopeOver({ projects: many, grants });
    const ids = many.map(({ id }) => id);
    const tooMany = Array.from({ length: LWQL_MAX_WIDGET_PROJECTS + 1 }, (_, index) => `x${index}`);

    const read = await service.readableByMember({
      userId: "user-1",
      anchorProjectId: "p0",
      projectIds: ids,
    });

    expect(read).toHaveLength(120);
    await expect(
      service.readableByMember({ userId: "user-1", anchorProjectId: "p0", projectIds: tooMany }),
    ).rejects.toThrow(`name at most ${LWQL_MAX_WIDGET_PROJECTS} projects`);
  });

  it("decides every listed project in one batch, so an early miss costs the same", async () => {
    const { service, batches } = scopeOver({
      projects: [project("a"), project("b")],
      grants: { a: ["analytics:view"], b: ["analytics:view"] },
    });

    await refusalOf(
      service.readableByMember({
        userId: "user-1",
        anchorProjectId: "a",
        projectIds: ["x", "a", "b"],
      }),
    );

    expect(batches).toHaveLength(1);
    expect(batches[0]?.toSorted()).toEqual(["a", "b"]);
  });

  /** @scenario "AC207c Project: a query stores at most as many projects as a member's list may hold" */
  it("refuses a list over the member cap with a clear message, before any lookup", async () => {
    const { service, batches } = scopeOver({ projects: [], grants: {} });
    const projectIds = Array.from(
      { length: LWQL_MAX_MEMBER_PROJECTS + 1 },
      (_, index) => `p${index}`,
    );

    await expect(
      service.resolveMemberProjects({ userId: "user-1", anchorProjectId: "a", projectIds }),
    ).rejects.toThrow(`name at most ${LWQL_MAX_MEMBER_PROJECTS} projects`);
    expect(batches).toEqual([]);
  });

  it("lets an authz outage propagate instead of reading it as a missing project", async () => {
    const outage = new Error("authz unavailable");
    const failing = LangWatchQLQueryScopeService.create({
      projects: createApiFixture<ProjectApi>({
        findOrganizationId: () => Promise.resolve(ORGANIZATION_ID),
        listByOrganization: () =>
          Promise.resolve({
            data: [project("a")],
            pagination: { page: 1, limit: 1, total: 1 },
          }),
      }),
      authz: createApiFixture<AuthzApi>({ canBatchByIds: () => Promise.reject(outage) }),
      dataPrivacy: createApiFixture<DataPrivacyApi>({}),
    });

    await expect(
      failing.readableByMember({ userId: "user-1", anchorProjectId: "a", projectIds: ["a"] }),
    ).rejects.toBe(outage);
  });
});

describe("given two members, each with a personal project", () => {
  const MEMBER = "user-member";
  const OTHER_MEMBER = "user-other-member";
  const MINE = project("mine", { isPersonal: true, ownerUserId: OTHER_MEMBER });
  const THEIRS = project("theirs", { isPersonal: true, ownerUserId: MEMBER });
  const OWNERLESS = project("ownerless", { isPersonal: true });
  const SHARED = project("shared");
  const AGGREGATE = project("agg", { kind: PROJECT_KIND.AGGREGATE });
  const ADMIN = "user-admin";
  const GROUP_ADMIN = "user-group-admin";
  /** Reads the personal projects by a grant, which is no look. */
  const GRANTED = "user-granted";
  // Which grants make an admin is authz's to say (its own tests); here it lets both see inside.
  const ADMINS = [
    ["by role", ADMIN],
    ["through a group", GROUP_ADMIN],
  ] as const;
  const TOKEN_OF_ADMIN = {
    kind: "cliAccessToken",
    userId: ADMIN,
    organizationId: ORGANIZATION_ID,
    teamId: THEIRS.teamId,
  } as const;
  const EVERY_ID = ["agg", "mine", "ownerless", "shared", "theirs"];
  const ROLES = {
    [ADMIN]: "ADMIN",
    [GROUP_ADMIN]: "MEMBER",
    [MEMBER]: "MEMBER",
    [OTHER_MEMBER]: "MEMBER",
    "user-other-permissions": "MEMBER",
    "user-lite": "EXTERNAL",
    "user-developer": "DEVELOPER",
  } as const;

  /** Whom authz lets into each personal project; everybody reads the others. */
  const LET_IN: Readonly<Record<string, readonly string[]>> = {
    [MINE.id]: [OTHER_MEMBER, ADMIN, GROUP_ADMIN, NO_USER, GRANTED],
    [THEIRS.id]: [MEMBER, ADMIN, GROUP_ADMIN, NO_USER, GRANTED],
    [OWNERLESS.id]: [ADMIN, GROUP_ADMIN, NO_USER, GRANTED],
  };
  const organization = ({
    withheld = [],
    outage,
  }: { withheld?: readonly string[]; outage?: Error } = {}) => {
    const projects = [SHARED, MINE, THEIRS, OWNERLESS, AGGREGATE];
    const grants = Object.fromEntries(
      projects.map(({ id }) => [id, withheld.includes(id) ? [] : ["analytics:view"]]),
    );
    return scopeOver({
      projects,
      grants,
      roles: ROLES,
      isClosedTo: ({ userId, projectId }) => LET_IN[projectId]?.includes(userId) === false,
      lookers: [ADMIN, GROUP_ADMIN, NO_USER],
      ...(outage ? { outage } : {}),
    });
  };
  const everywhere = () => organization().service;
  type Ask = { userId: string; projectIds: string[]; service?: LangWatchQLQueryScopeService };
  const DOORS = {
    "a card run": ({ userId, projectIds, service = everywhere() }: Ask) =>
      service
        .resolveMemberProjects({ userId, projectIds, anchorProjectId: SHARED.id })
        .then(({ projects }) => projects),
    "a widget save": ({ userId, projectIds, service = everywhere() }: Ask) =>
      service.readableByMember({ userId, projectIds, anchorProjectId: SHARED.id }),
    "a personal key": ({ userId, projectIds, service = everywhere() }: Ask) =>
      service
        .resolve({ reach: keyOf(userId), projects: projectIds })
        .then(({ projects }) => projects),
  };
  const refusalOf = async (run: Promise<unknown>) => {
    const { code, message, meta, httpStatus } = (await run.catch(
      (error: unknown) => error,
    )) as Record<string, unknown>;
    return { code, message, meta, httpStatus };
  };

  describe.each(Object.entries(DOORS))("when %s names projects", (_door, ask) => {
    /** @scenario "QP09d With overseer access on, an overseer reads a member's personal project" */
    it("refuses another member's personal project exactly as a missing one", async () => {
      const refused = await refusalOf(ask({ userId: OTHER_MEMBER, projectIds: [THEIRS.id] }));

      expect(refused).toMatchObject({ code: "project_not_found", httpStatus: 404 });
      expect(refused).toEqual(await refusalOf(ask({ userId: OTHER_MEMBER, projectIds: ["nope"] })));
    });

    /** @scenario "QP09d With overseer access on, an overseer reads a member's personal project" */
    it("refuses the whole list when it stands beside a shared project", async () => {
      await expect(
        ask({ userId: OTHER_MEMBER, projectIds: [SHARED.id, THEIRS.id] }),
      ).rejects.toMatchObject({ code: "project_not_found" });
    });

    /** @scenario "QP09d With overseer access on, an overseer reads a member's personal project" */
    it("refuses a personal project with no owner", async () => {
      await expect(ask({ userId: OTHER_MEMBER, projectIds: [OWNERLESS.id] })).rejects.toMatchObject(
        { code: "project_not_found" },
      );
    });

    /** @scenario "QP09d With overseer access on, an overseer reads a member's personal project" */
    it("reads the owner their own, beside a shared project", async () => {
      expect(await ask({ userId: MEMBER, projectIds: [SHARED.id, THEIRS.id] })).toEqual([
        { id: "shared", lwqlKey: "lwql-shared" },
        { id: "theirs", lwqlKey: "lwql-theirs" },
      ]);
    });

    /** @scenario "QP09d With overseer access on, an overseer reads a member's personal project" */
    it.each(ADMINS)(
      "reads an organization admin %s a member's and an ownerless one, beside a shared project",
      async (_how, userId) => {
        const projectIds = [SHARED.id, THEIRS.id, OWNERLESS.id];

        expect(await ask({ userId, projectIds })).toEqual([
          { id: "shared", lwqlKey: "lwql-shared" },
          { id: "theirs", lwqlKey: "lwql-theirs" },
          { id: "ownerless", lwqlKey: "lwql-ownerless" },
        ]);
      },
    );

    /** @scenario "QP09d With overseer access on, an overseer reads a member's personal project" */
    it.each([
      ["a member with other permissions", "user-other-permissions"],
      ["a Lite Member", "user-lite"],
      ["a Developer", "user-developer"],
      ["a person authz answers no role for", "user-disabled"],
    ])("refuses %s, whom authz does not let in", async (_who, userId) => {
      for (const { id } of [THEIRS, OWNERLESS]) {
        await expect(ask({ userId, projectIds: [id] })).rejects.toMatchObject({
          code: "project_not_found",
        });
      }
    });

    /** @scenario "QP09d With overseer access on, an overseer reads a member's personal project" */
    it("refuses an admin's whole list when one project in it is missing", async () => {
      await expect(ask({ userId: ADMIN, projectIds: [THEIRS.id, "nope"] })).rejects.toMatchObject({
        code: "project_not_found",
      });
    });

    /** @scenario "QP09f An outage while asking who may read fails the run" */
    it("lets an authz outage propagate, as neither a yes nor a missing project", async () => {
      const outage = new Error("authz unavailable");
      const { service } = organization({ outage });

      await expect(ask({ userId: OTHER_MEMBER, projectIds: [THEIRS.id], service })).rejects.toBe(
        outage,
      );
    });

    /** @scenario "QP09d With overseer access on, an overseer reads a member's personal project" */
    it("reads whom a grant lets in, who looks inside as no overseer", async () => {
      const projectIds = [THEIRS.id, OWNERLESS.id, SHARED.id];

      expect((await ask({ userId: GRANTED, projectIds })).map(({ id }) => id)).toEqual(projectIds);
    });
  });

  describe("when a run reads several projects", () => {
    const projectIds = [SHARED.id, MINE.id, THEIRS.id];

    /** @scenario "PP18 One look writes one row" */
    it("records one look for a person's run, naming every project it reads", async () => {
      const { service, recorded } = organization();

      await service.resolveMemberProjects({
        userId: ADMIN,
        projectIds,
        anchorProjectId: SHARED.id,
      });

      expect(recorded).toEqual([
        {
          principal: { type: "user", id: ADMIN },
          organizationId: ORGANIZATION_ID,
          projectIds,
          permission: "analytics:view",
        },
      ]);
    });

    /** @scenario "PP18d A staff member acting as an admin is named in the record" */
    it("names the staff member behind the run's own proof", async () => {
      const { service, recorded } = organization();

      await service.resolveMemberProjects({
        userId: ADMIN,
        projectIds,
        anchorProjectId: SHARED.id,
        authorization: sealAuthorization({
          actor: { type: "user", id: ADMIN, impersonatorId: "user-staff" },
          principal: { type: "user", id: ADMIN },
          scope: { organizationId: ORGANIZATION_ID },
          grants: [{ projectId: SHARED.id, permissions: ["analytics:view"], via: [], kind: "own" }],
          expiresAt: Number.MAX_SAFE_INTEGER,
          purpose: { kind: "route", route: "analytics.lwql.query" },
        }),
      });

      expect(recorded).toEqual([expect.objectContaining({ impersonatorId: "user-staff" })]);
    });

    /** @scenario "PP18 One look writes one row" */
    it.each([
      ["named projects", { projects: projectIds }, projectIds],
      ['"all"', undefined, EVERY_ID],
    ] as const)("records one look for a key's run over %s", async (_what, named, read) => {
      const { service, recorded } = organization();
      const reach = keyOf(ADMIN);

      await (named
        ? service.resolve({ reach, requireProjects: true, ...named })
        : service.resolveAll({ reach }));

      expect(recorded).toEqual([
        {
          principal: { type: "apiKey", id: reach.apiKeyId },
          organizationId: ORGANIZATION_ID,
          projectIds: read,
          permission: "analytics:view",
        },
      ]);
    });

    /** @scenario "PP18 One look writes one row" */
    it("records an access token's run under its person, once", async () => {
      const { service, recorded, recordingChecks } = organization();
      const reach = { ...TOKEN_OF_ADMIN, projectId: THEIRS.id };

      await service.resolve({ reach, requireProjects: true });

      expect(recorded).toEqual([
        {
          principal: { type: "user", id: ADMIN },
          organizationId: ORGANIZATION_ID,
          projectIds: [THEIRS.id],
          permission: "analytics:view",
        },
      ]);
      expect(recordingChecks).toEqual([]);
    });
  });

  describe("when nothing is read", () => {
    /** @scenario "PP18b What is not a look writes no row" */
    it.each([
      ["a key in the owner's name, whoever made it", { ...keyOf(MEMBER) }, [THEIRS.id]],
      ["an access token", { ...TOKEN_OF_ADMIN, projectId: THEIRS.id }, []],
    ])("asks for no record on behalf of %s", async (_whose, reach, askedAbout) => {
      const { service, asked, recorded, recordingChecks } = organization();

      await service.assertReadableByKey({ reach, projectIds: [THEIRS.id] });
      await service.resolve({ reach });
      await service.holdsQueryPermission({
        reach:
          reach.kind === "apiKey"
            ? { ...reach, resolvedProject: { id: THEIRS.id, teamId: THEIRS.teamId } }
            : reach,
      });

      expect(asked.map((a) => a.projectId)).toEqual(expect.arrayContaining(askedAbout));
      expect(recordingChecks).toEqual([]);
      expect(recorded).toEqual([]);
    });

    /** @scenario "PP18b What is not a look writes no row" */
    it("records nothing for a stored widget, a described catalogue or a refused run", async () => {
      const { service, recorded } = organization();
      const projectIds = [THEIRS.id];
      const anchorProjectId = SHARED.id;

      await service.readableByMember({ userId: ADMIN, projectIds, anchorProjectId });
      await service.assertReadableByKey({ reach: keyOf(ADMIN), projectIds });
      await service.resolve({ reach: keyOf(ADMIN) });
      const refused = { userId: OTHER_MEMBER, projectIds, anchorProjectId };
      await expect(service.resolveMemberProjects(refused)).rejects.toMatchObject({
        code: "project_not_found",
      });

      expect(recorded).toEqual([]);
    });
  });

  describe("when an organization admin's key has a scope without a personal project", () => {
    /** @scenario "QP09e An organization admin's key reads no project outside its own scope" */
    it('refuses it by name, and leaves it out of "all"', async () => {
      const { service } = organization({ withheld: [THEIRS.id] });
      const reach = keyOf(ADMIN);

      await expect(service.resolve({ reach, projects: [THEIRS.id] })).rejects.toMatchObject({
        code: "project_not_found",
      });
      expect((await service.resolveAll({ reach })).projects.map(({ id }) => id)).toEqual(
        EVERY_ID.filter((id) => id !== THEIRS.id),
      );
    });
  });

  describe('when a key asks for "all"', () => {
    const idsFor = async (userId: string | null, { service } = organization()) =>
      (await service.resolveAll({ reach: keyOf(userId) })).projects.map(({ id }) => id);

    /** @scenario "QP09d With overseer access on, an overseer reads a member's personal project" */
    it.each([
      ["a member", OTHER_MEMBER, ["agg", "mine", "shared"]],
      ["the owner of another", MEMBER, ["agg", "shared", "theirs"]],
      ["a member with other permissions", "user-other-permissions", ["agg", "shared"]],
      ["someone a grant lets in", GRANTED, EVERY_ID],
    ])("reads %s what authz lets them read", async (_who, userId, ids) => {
      expect(await idsFor(userId)).toEqual(ids);
    });

    /** @scenario "QP09d With overseer access on, an overseer reads a member's personal project" */
    it.each(ADMINS)("reads an organization admin %s every project", async (_how, userId) => {
      expect(await idsFor(userId)).toEqual(EVERY_ID);
    });

    /** @scenario "QP09d With overseer access on, an overseer reads a member's personal project" */
    it("asks authz once, however many personal projects there are, and judges the key", async () => {
      const scope = organization();

      await idsFor(GROUP_ADMIN, scope);
      expect(scope.lookAsks).toEqual([
        {
          principal: { type: "apiKey", id: keyOf(GROUP_ADMIN).apiKeyId },
          projectIds: [MINE.id, THEIRS.id, OWNERLESS.id],
        },
      ]);
    });

    /** @scenario "PP18 One look writes one row" */
    it("leaves no single check of a personal project behind, which would write a row each", async () => {
      const scope = organization();

      await idsFor(null, scope);
      const personal = [MINE.id, THEIRS.id, OWNERLESS.id];
      expect(scope.asked.filter(({ projectId }) => personal.includes(projectId))).toEqual([]);
    });

    /** @scenario "QP09d With overseer access on, an overseer reads a member's personal project" */
    it("asks nothing when only shared and own projects are there", async () => {
      const { service, lookAsks } = scopeOver({
        projects: [SHARED, MINE],
        grants: { shared: ["analytics:view"], mine: ["analytics:view"] },
      });

      await service.resolveAll({ reach: keyOf(OTHER_MEMBER) });
      expect(lookAsks).toEqual([]);
    });

    /** @scenario "QP09f An outage while asking who may read fails the run" */
    it("lets an authz outage propagate instead of answering a shorter list", async () => {
      const outage = new Error("authz unavailable");

      await expect(idsFor(OTHER_MEMBER, organization({ outage }))).rejects.toBe(outage);
    });

    /** @scenario "QP09d With overseer access on, an overseer reads a member's personal project" */
    it("reads a key with no user every project authz lets it", async () => {
      expect(await idsFor(null)).toEqual(EVERY_ID);
    });
  });

  describe("when a write asks whether a person's key may store projects", () => {
    const store = (projectIds: string[], userId = OTHER_MEMBER) =>
      everywhere().assertReadableByKey({ reach: keyOf(userId), projectIds });

    /** @scenario "QP09d With overseer access on, an overseer reads a member's personal project" */
    it("refuses another member's personal project and passes a shared one", async () => {
      await expect(store([THEIRS.id])).rejects.toMatchObject({ code: "project_not_found" });
      await expect(store([SHARED.id])).resolves.toBeUndefined();
    });

    /** @scenario "QP09d With overseer access on, an overseer reads a member's personal project" */
    it("passes another member's personal project for an organization admin's key", async () => {
      await expect(store([THEIRS.id], ADMIN)).resolves.toBeUndefined();
    });
  });

  describe("when the card is an aggregate project's", () => {
    const named = { userId: OTHER_MEMBER, projectIds: [THEIRS.id], anchorProjectId: AGGREGATE.id };

    /** @scenario "QP09d With overseer access on, an overseer reads a member's personal project" */
    it("refuses a run naming another member's personal project", async () => {
      await expect(everywhere().resolveMemberProjects(named)).rejects.toMatchObject({
        code: "project_not_found",
      });
    });
  });
});
