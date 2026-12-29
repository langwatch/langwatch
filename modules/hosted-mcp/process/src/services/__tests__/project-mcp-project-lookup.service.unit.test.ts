/**
 * @vitest-environment node
 */
import type { ApiKeyApi, ResolvedApiKeyCredential } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { Logger } from "@langwatch/observability";
import type { ProjectIdentity } from "@langwatch/project-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { ProjectMcpProjectLookupService } from "../project-mcp-project-lookup.service.ts";

const LEGACY_KEY = "sk-lw-legacy";
const API_KEY = "sk-lw-current";
const MULTI_PROJECT_KEY = "sk-lw-several";

function identityOf({
  id = "project-1",
  kind = "application",
  isPersonal = false,
}: {
  id?: string;
  kind?: string;
  isPersonal?: boolean;
} = {}): ProjectIdentity {
  return {
    id,
    name: `Project ${id}`,
    slug: id,
    teamId: "team-1",
    organizationId: "org-1",
    isPersonal,
    ownerUserId: isPersonal ? "olive" : null,
    kind,
  };
}

function apiKeyOf(project: ProjectIdentity): ResolvedApiKeyCredential {
  return {
    type: "apiKey",
    apiKeyId: "key-1",
    userId: "olive",
    organizationId: project.organizationId,
    ingestSourceType: null,
    ingestionTemplateId: null,
    project,
  };
}

/** The api-key module's one lookup, as it answers each token here. */
function resolveAs({ legacy, current }: { legacy: ProjectIdentity; current: ProjectIdentity }) {
  return async ({ token, projectId }: { token: string; projectId?: string | null }) => {
    if (token === LEGACY_KEY) return { type: "legacyProjectKey" as const, project: legacy };
    if (token === API_KEY) return apiKeyOf(current);
    if (token === MULTI_PROJECT_KEY && projectId === "project-2") {
      return apiKeyOf(identityOf({ id: "project-2" }));
    }
    if (token === MULTI_PROJECT_KEY && projectId === "project-3") {
      return apiKeyOf(identityOf({ id: "project-3" }));
    }
    return null;
  };
}

function lookupFor({
  kind = "application",
  enabled = ["legacy_project_key_full_access"],
  isPersonal = false,
  used = [],
  listed = [],
  refused = [],
  recordFails = false,
  logger = { info: () => {}, warn: () => {}, error: () => {} },
}: {
  kind?: string;
  enabled?: readonly string[];
  isPersonal?: boolean;
  used?: string[];
  listed?: string[];
  refused?: string[];
  recordFails?: boolean;
  logger?: Pick<Logger, "info" | "warn" | "error">;
} = {}) {
  const identity = identityOf({ kind, isPersonal });
  return ProjectMcpProjectLookupService.create({
    apiKeys: createApiFixture<ApiKeyApi>({
      findResolvedToken: resolveAs({ legacy: identity, current: identity }),
      resolveOrganizationToken: async ({ token }) =>
        token === MULTI_PROJECT_KEY
          ? {
              ok: true,
              resolved: {
                type: "apiKey-org",
                apiKeyId: "key-2",
                userId: "olive",
                organizationId: "org-1",
              },
            }
          : { ok: false, reason: "unusable_credential" },
      getOrgProjects: async ({ organizationId }) => {
        listed.push(organizationId);
        return [
          { id: "project-1", name: "Project project-1", teamId: "team-1" },
          { id: "project-2", name: "Project project-2", teamId: "team-1" },
          { id: "project-3", name: "Project project-3", teamId: "team-1" },
        ];
      },
      markUsed: ({ id }) => void used.push(id),
      recordLegacyKeyRefusal: async ({ projectId }) => {
        refused.push(projectId);
        if (recordFails) throw new Error("the record failed");
      },
    }),
    // As authz answers a caller that names nobody: every personal project is closed to it.
    authorization: createApiFixture<AuthzApi>({
      findClosedPersonalProjects: async ({ asker, projectIds }) =>
        new Set(isPersonal && asker.type === "anonymous" ? projectIds : []),
    }),
    featureFlags: createApiFixture<FeatureFlagApi>({
      isEnabled: async (flag) => enabled.includes(flag),
    }),
    logger,
  });
}

describe("given a key belonging to a project", () => {
  it("answers the live project when it is an ordinary one on the full-access flag", async () => {
    await expect(
      lookupFor({ kind: "application" }).resolveLiveProjectByApiKey({ apiKey: LEGACY_KEY }),
    ).resolves.toEqual({ kind: "live", project: { id: "project-1", teamId: "team-1" } });
  });

  it("answers unknown when it is an aggregate, which accepts no key", async () => {
    await expect(
      lookupFor({ kind: "aggregate" }).resolveLiveProjectByApiKey({ apiKey: LEGACY_KEY }),
    ).resolves.toEqual({ kind: "unknown" });
  });

  /** @scenario "The hosted MCP refuses a legacy project key on an enforced project" */
  it("answers ingestion_only when the project is enforced and not on the full-access flag", async () => {
    await expect(
      lookupFor({
        kind: "application",
        enabled: ["legacy_project_key_scope_enforced"],
      }).resolveLiveProjectByApiKey({ apiKey: LEGACY_KEY }),
    ).resolves.toEqual({ kind: "ingestion_only", personalProject: false });
  });

  /** @scenario "PP13 A closed personal project's legacy project key only sends" */
  /** @scenario "PP13b With overseer access on, the legacy project key still only sends" */
  it("answers ingestion_only for a personal project, on the full-access flag too", async () => {
    await expect(
      lookupFor({ kind: "application", isPersonal: true }).resolveLiveProjectByApiKey({
        apiKey: LEGACY_KEY,
      }),
    ).resolves.toEqual({ kind: "ingestion_only", personalProject: true });
  });

  /** @scenario "The hosted MCP remembers the refusal of a personal project's old key" */
  it("passes a personal project's refusal on to be remembered, and a shared one's not", async () => {
    const refused: string[] = [];
    await lookupFor({ isPersonal: true, refused }).resolveLiveProjectByApiKey({
      apiKey: LEGACY_KEY,
    });
    await lookupFor({
      enabled: ["legacy_project_key_scope_enforced"],
      refused,
    }).resolveLiveProjectByApiKey({ apiKey: LEGACY_KEY });

    expect(refused).toEqual(["project-1"]);
  });

  /** @scenario "The hosted MCP remembers the refusal of a personal project's old key" */
  it("refuses the same way when remembering fails, and only logs the failure", async () => {
    const { logger, lines } = createTestLogger();
    await expect(
      lookupFor({ isPersonal: true, recordFails: true, logger }).resolveLiveProjectByApiKey({
        apiKey: LEGACY_KEY,
      }),
    ).resolves.toEqual({ kind: "ingestion_only", personalProject: true });
    await new Promise((settled) => setImmediate(settled));

    expect(lines.findLine("error", "a legacy key refusal was not recorded")).toBeDefined();
  });

  /** @scenario "The hosted MCP admits an unenforced project's legacy key and logs it" */
  it("answers the live project when the project is on no flag", async () => {
    await expect(
      lookupFor({ kind: "application", enabled: [] }).resolveLiveProjectByApiKey({
        apiKey: LEGACY_KEY,
      }),
    ).resolves.toEqual({ kind: "live", project: { id: "project-1", teamId: "team-1" } });
  });
});

describe("given an API key made in Settings", () => {
  /** @scenario "An API key bound to one project opens a hosted MCP session for that project" */
  it("answers the live project the key is bound to, and marks the key used", async () => {
    const used: string[] = [];
    await expect(
      lookupFor({ enabled: [], used }).resolveLiveProjectByApiKey({ apiKey: API_KEY }),
    ).resolves.toEqual({ kind: "live", project: { id: "project-1", teamId: "team-1" } });
    expect(used).toEqual(["key-1"]);
  });

  /** @scenario "A personal project's API key opens a hosted MCP session" */
  it("answers a personal project live for its owner's key, where the project's own key is refused", async () => {
    const lookup = lookupFor({ isPersonal: true });
    await expect(lookup.resolveLiveProjectByApiKey({ apiKey: API_KEY })).resolves.toEqual({
      kind: "live",
      project: { id: "project-1", teamId: "team-1" },
    });
    await expect(lookup.resolveLiveProjectByApiKey({ apiKey: LEGACY_KEY })).resolves.toEqual({
      kind: "ingestion_only",
      personalProject: true,
    });
  });

  /** @scenario "An API key reaching several projects is told how to name one" */
  it("answers project_required with the projects it reaches when it names none", async () => {
    await expect(
      lookupFor().resolveLiveProjectByApiKey({ apiKey: MULTI_PROJECT_KEY }),
    ).resolves.toEqual({
      kind: "project_required",
      projects: [
        { id: "project-2", name: "Project project-2" },
        { id: "project-3", name: "Project project-3" },
      ],
    });
  });

  /** @scenario "An API key reaching several projects is told how to name one" */
  it("lists no projects when only its liveness is asked", async () => {
    const listed: string[] = [];

    await expect(
      lookupFor({ listed }).resolveLiveProjectByApiKey({
        apiKey: MULTI_PROJECT_KEY,
        listReachable: false,
      }),
    ).resolves.toEqual({ kind: "project_required", projects: [] });
    expect(listed).toEqual([]);
  });

  /** @scenario "An API key reaching several projects is told how to name one" */
  it("answers the project the key names with X-Project-Id", async () => {
    await expect(
      lookupFor().resolveLiveProjectByApiKey({
        apiKey: MULTI_PROJECT_KEY,
        projectId: "project-3",
      }),
    ).resolves.toEqual({ kind: "live", project: { id: "project-3", teamId: "team-1" } });
  });

  /** @scenario "A revoked or unknown API key is refused by the hosted MCP" */
  it("answers unknown for a key the lookup does not resolve, named project or not", async () => {
    const lookup = lookupFor();
    await expect(lookup.resolveLiveProjectByApiKey({ apiKey: "sk-lw-revoked" })).resolves.toEqual({
      kind: "unknown",
    });
    await expect(
      lookup.resolveLiveProjectByApiKey({ apiKey: MULTI_PROJECT_KEY, projectId: "project-9" }),
    ).resolves.toEqual({ kind: "unknown" });
  });
});

/** One organization key, its projects and which personal ones authz closes to it. */
function lookupWith({
  resolve,
  orgProjects = [],
  closed = [],
  staff = false,
  asked = [],
  used = [],
}: {
  resolve: (projectId: string | null | undefined) => ResolvedApiKeyCredential | null;
  orgProjects?: readonly string[];
  closed?: readonly string[];
  staff?: boolean;
  asked?: unknown[];
  used?: string[];
}) {
  return ProjectMcpProjectLookupService.create({
    apiKeys: createApiFixture<ApiKeyApi>({
      findResolvedToken: async ({ projectId }) => resolve(projectId),
      resolveOrganizationToken: async () => ({
        ok: true,
        resolved: {
          type: "apiKey-org",
          apiKeyId: "key-9",
          userId: "adam",
          organizationId: "org-1",
          ...(staff ? { isStaffAccessKey: true } : {}),
        },
      }),
      getOrgProjects: async () =>
        orgProjects.map((id) => ({ id, name: `Project ${id}`, teamId: "team-1" })),
      markUsed: ({ id }) => void used.push(id),
    }),
    authorization: createApiFixture<AuthzApi>({
      findClosedPersonalProjects: async ({ asker, projectIds }) => {
        asked.push({ asker, projectIds });
        return new Set(projectIds.filter((id) => closed.includes(id)));
      },
    }),
    featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => false }),
    logger: { info: () => {}, warn: () => {}, error: () => {} },
  });
}

/** Adam's organization key, resolving in each project it is asked about. */
function reachableBy(personal: readonly string[]) {
  return (projectId: string | null | undefined): ResolvedApiKeyCredential | null => {
    if (!projectId) return null;
    const project = identityOf({ id: projectId, isPersonal: personal.includes(projectId) });
    return {
      type: "apiKey",
      apiKeyId: "key-9",
      userId: "adam",
      organizationId: project.organizationId,
      ingestSourceType: null,
      ingestionTemplateId: null,
      project,
    };
  };
}

describe("given an API key reaching other people's personal projects", () => {
  /** @scenario "An API key reaching several projects is told how to name one" */
  it("leaves the personal projects closed to the key out of the list, asking with the key", async () => {
    const asked: unknown[] = [];
    const lookup = lookupWith({
      resolve: reachableBy(["olive-personal", "adam-personal"]),
      orgProjects: ["shared", "olive-personal", "adam-personal"],
      closed: ["olive-personal"],
      asked,
    });

    await expect(lookup.resolveLiveProjectByApiKey({ apiKey: API_KEY })).resolves.toEqual({
      kind: "project_required",
      projects: [
        { id: "shared", name: "Project shared" },
        { id: "adam-personal", name: "Project adam-personal" },
      ],
    });
    expect(asked).toEqual([
      { asker: { type: "apiKey", id: "key-9" }, projectIds: ["olive-personal", "adam-personal"] },
    ]);
  });

  /** @scenario "A revoked or unknown API key is refused by the hosted MCP" */
  it("answers unknown when X-Project-Id names one closed to it, and marks nothing used", async () => {
    const used: string[] = [];
    const lookup = lookupWith({
      resolve: reachableBy(["olive-personal"]),
      closed: ["olive-personal"],
      used,
    });

    await expect(
      lookup.resolveLiveProjectByApiKey({ apiKey: API_KEY, projectId: "olive-personal" }),
    ).resolves.toEqual({ kind: "unknown" });
    expect(used).toEqual([]);
  });

  /** @scenario "A personal project's API key opens a hosted MCP session" */
  it("opens a personal project the key may look inside, its owner's own", async () => {
    const lookup = lookupWith({ resolve: reachableBy(["adam-personal"]) });

    await expect(
      lookup.resolveLiveProjectByApiKey({ apiKey: API_KEY, projectId: "adam-personal" }),
    ).resolves.toEqual({ kind: "live", project: { id: "adam-personal", teamId: "team-1" } });
  });
});

describe("given a staff access key", () => {
  /** @scenario "A revoked or unknown API key is refused by the hosted MCP" */
  it("answers unknown whether or not it names a project, and marks nothing used", async () => {
    const used: string[] = [];
    const staffKey = (projectId: string | null | undefined): ResolvedApiKeyCredential | null => {
      const resolved = reachableBy([])(projectId);
      return resolved?.type === "apiKey" ? { ...resolved, isStaffAccessKey: true } : null;
    };
    const lookup = lookupWith({ resolve: staffKey, staff: true, orgProjects: ["shared"], used });

    await expect(
      lookup.resolveLiveProjectByApiKey({ apiKey: API_KEY, projectId: "shared" }),
    ).resolves.toEqual({ kind: "unknown" });
    await expect(lookup.resolveLiveProjectByApiKey({ apiKey: API_KEY })).resolves.toEqual({
      kind: "unknown",
    });
    expect(used).toEqual([]);
  });
});

describe("given an API key on an aggregate project", () => {
  /** @scenario "A revoked or unknown API key is refused by the hosted MCP" */
  it("answers unknown, as an aggregate accepts no key", async () => {
    const lookup = lookupWith({
      resolve: () => apiKeyOf(identityOf({ id: "rollup", kind: "aggregate" })),
    });

    await expect(lookup.resolveLiveProjectByApiKey({ apiKey: API_KEY })).resolves.toEqual({
      kind: "unknown",
    });
  });
});

describe("given an API key reaching more projects than are listed", () => {
  /** @scenario "An API key reaching several projects is told how to name one" */
  it("lists from the organization's first fifty, as REST does", async () => {
    const ids = Array.from({ length: 60 }, (_, index) => `project-${index}`);
    const lookup = lookupWith({ resolve: reachableBy([]), orgProjects: ids });

    const answer = await lookup.resolveLiveProjectByApiKey({ apiKey: API_KEY });

    expect(answer.kind === "project_required" && answer.projects.map(({ id }) => id)).toEqual(
      ids.slice(0, 50),
    );
  });
});
