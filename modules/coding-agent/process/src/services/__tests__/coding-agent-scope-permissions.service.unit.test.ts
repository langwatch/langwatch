/** @see specs/ai-gateway/governance/personal-project-privacy.feature */
import {
  type AuthzPersonalProjectLooksInput,
  PersonalProjectLookNotRecordedError,
} from "@langwatch/authz-contract";
import { describe, expect, it } from "vitest";

import {
  type CodingAgentScopeCaller,
  CodingAgentScopePermissionsService,
} from "../coding-agent-scope-permissions.service.ts";

const ORG = "org-acme";
const project = (id: string) => ({
  id,
  name: id,
  slug: id,
  teamId: `team-${id}`,
  isPersonal: true,
});

/** Authz letting the caller read the traces of some projects and the costs of others. */
function permissions({ traces, costs }: { traces: string[]; costs: string[] }) {
  const looks: AuthzPersonalProjectLooksInput[] = [];
  let failure: Error | null = null;
  const held: Record<string, string[]> = { "traces:view": traces, "cost:view": costs };
  const service = CodingAgentScopePermissionsService.create({
    authz: {
      canBatchPermissionsByIds: async ({ permissions: asked, projects }) => ({
        organizationRole: null,
        byPermission: new Map(
          asked.map((permission) => [
            permission,
            {
              teams: new Map(),
              projects: new Map(
                projects.map(({ projectId }) => [
                  projectId,
                  held[permission]?.includes(projectId) ?? false,
                ]),
              ),
            },
          ]),
        ),
      }),
      recordPersonalProjectLooks: async (look) => {
        if (failure) throw failure;
        looks.push(look);
      },
    },
  });
  const cuts = (caller: CodingAgentScopeCaller) =>
    service.projectCuts({
      caller,
      organizationId: ORG,
      projects: [project("olive"), project("adam"), project("shop")],
      permissions: ["traces:view", "cost:view"],
    });
  return {
    looks,
    cuts,
    fail: (error: Error) => {
      failure = error;
    },
  };
}

describe("given a pull-request rollup over many projects", () => {
  /** @scenario "PP18 One look writes one row" */
  it("records one look over the projects whose sessions it reads, not those it only prices", async () => {
    const { cuts, looks } = permissions({ traces: ["olive", "shop"], costs: ["olive", "adam"] });

    const found = await cuts({ kind: "user", userId: "adam", impersonatorId: "staff" });

    expect(found.get("traces:view")).toEqual(new Set(["olive", "shop"]));
    expect(found.get("cost:view")).toEqual(new Set(["olive", "adam"]));
    expect(looks).toEqual([
      {
        principal: { type: "user", id: "adam" },
        organizationId: ORG,
        projectIds: ["olive", "shop"],
        permission: "traces:view",
        impersonatorId: "staff",
      },
    ]);
  });

  /** @scenario "PP18 One look writes one row" */
  it("records a key's look as the key's, whoever its user is", async () => {
    const { cuts, looks } = permissions({ traces: ["olive"], costs: [] });

    await cuts({ kind: "apiKey", apiKeyId: "key-ada", userId: "ada" });

    expect(looks).toEqual([
      expect.objectContaining({
        principal: { type: "apiKey", id: "key-ada" },
        impersonatorId: null,
      }),
    ]);
  });

  /** @scenario "PP18b What is not a look writes no row" */
  it("records nothing where it may read no sessions", async () => {
    const { cuts, looks } = permissions({ traces: [], costs: ["olive"] });

    await cuts({ kind: "user", userId: "adam" });

    expect(looks).toEqual([]);
  });

  /** @scenario "PP19 A look that cannot be recorded is refused" */
  it("answers nothing when its look is refused for want of a record", async () => {
    const { cuts, fail } = permissions({ traces: ["olive"], costs: ["olive"] });
    fail(new PersonalProjectLookNotRecordedError());

    await expect(cuts({ kind: "user", userId: "vera" })).rejects.toBeInstanceOf(
      PersonalProjectLookNotRecordedError,
    );
  });
});
