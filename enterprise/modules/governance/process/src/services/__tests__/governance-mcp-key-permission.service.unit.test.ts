import type { ApiKeyApi, ResolvedApiKeyCredential } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { GovernanceMcpKeyPermissionService } from "../governance-mcp-key-permission.service.ts";

const project = {
  id: "project_1",
  name: "ACME Support",
  slug: "acme-support",
  teamId: "team_1",
  organizationId: "org_1",
  isPersonal: false,
  ownerUserId: null,
  kind: "application",
};

const apiKey: ResolvedApiKeyCredential = {
  type: "apiKey",
  apiKeyId: "ak_1",
  userId: "user_1",
  organizationId: "org_1",
  ingestSourceType: null,
  ingestionTemplateId: null,
  project,
};

function holds({
  resolved,
  granted = true,
}: {
  resolved: ResolvedApiKeyCredential | null;
  granted?: boolean;
}) {
  const asked: unknown[] = [];
  const service = GovernanceMcpKeyPermissionService.create({
    apiKeys: createApiFixture<ApiKeyApi>({
      findResolvedToken: async (input) => {
        asked.push({ resolve: input });
        return resolved;
      },
    }),
    permissions: createApiFixture<AuthzApi>({
      hasApiKeyPermission: async (input) => {
        asked.push({ grant: input });
        return granted;
      },
    }),
  });
  return {
    asked,
    answer: service.holds({
      apiKey: "sk-lw-key",
      projectId: "project_1",
      permission: "aiTools:view",
    }),
  };
}

describe("GovernanceMcpKeyPermissionService", () => {
  describe("given an API key resolved in the session's project", () => {
    /** @scenario "Each in-process tool is held to the API key's own permissions" */
    it("asks the key's grant at project scope, as the REST door does", async () => {
      const { answer, asked } = holds({ resolved: apiKey });

      expect(await answer).toBe(true);
      expect(asked).toEqual([
        { resolve: { token: "sk-lw-key", projectId: "project_1" } },
        {
          grant: {
            apiKeyId: "ak_1",
            userId: "user_1",
            organizationId: "org_1",
            scope: { type: "project", id: "project_1", teamId: "team_1" },
            permission: "aiTools:view",
          },
        },
      ]);
    });

    /** @scenario "Each in-process tool is held to the API key's own permissions" */
    it("holds nothing the key's grants refuse", async () => {
      expect(await holds({ resolved: apiKey, granted: false }).answer).toBe(false);
    });
  });

  describe("given a key that does not resolve to an API key in this project", () => {
    /** @scenario "Each in-process tool is held to the API key's own permissions" */
    it.each([
      ["revoked or unknown", null],
      ["an old project key", { type: "legacyProjectKey", project } as const],
      ["resolving to another project", { ...apiKey, project: { ...project, id: "project_2" } }],
    ] as const)("holds nothing when %s, never asking its grants", async (_case, resolved) => {
      const { answer, asked } = holds({ resolved });

      expect(await answer).toBe(false);
      expect(asked).toHaveLength(1);
    });
  });

  describe("when the standing of a key is read as its session opens", () => {
    function standing(resolved: ResolvedApiKeyCredential | null) {
      return GovernanceMcpKeyPermissionService.create({
        apiKeys: createApiFixture<ApiKeyApi>({ findResolvedToken: async () => resolved }),
        permissions: createApiFixture<AuthzApi>({}),
      }).standingOf({ apiKey: "sk-lw-key", projectId: "project_1" });
    }

    /** @scenario "Each in-process tool is held to the API key's own permissions" */
    it("tells a staff key and a key no person owns apart, as the REST door does", async () => {
      expect(await standing(apiKey)).toEqual({ live: true, staffAccess: false, owned: true });
      expect(await standing({ ...apiKey, isStaffAccessKey: true, userId: null })).toEqual({
        live: true,
        staffAccess: true,
        owned: false,
      });
      expect(await standing({ ...apiKey, isLangyTeamKey: true, userId: null })).toEqual({
        live: true,
        staffAccess: false,
        owned: false,
      });
    });

    /** @scenario "Each in-process tool is held to the API key's own permissions" */
    it("is not live for a revoked, legacy or other-project key", async () => {
      for (const resolved of [
        null,
        { type: "legacyProjectKey", project } as const,
        { ...apiKey, project: { ...project, id: "project_2" } },
      ]) {
        expect(await standing(resolved)).toEqual({ live: false });
      }
    });
  });
});
