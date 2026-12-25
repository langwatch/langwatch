/**
 * Who the key door refuses when a signed-in person's access token asks a project route, such as
 * the LangWatch models list: the person's own role is asked live, at the token's own project.
 * @see specs/ai-gateway/langwatch-models-list.feature
 */
import { ProjectInvalidCredentialsError } from "@langwatch/api";
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { HandledError } from "@langwatch/handled-error";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { beforeEach, describe, expect, it } from "vitest";

import { ApiRestCredentialsService } from "../api-rest-credentials.service.ts";

const PROJECT = {
  id: "project_acme",
  name: "ACME",
  slug: "acme",
  teamId: "team_acme",
  organizationId: "org_acme",
  isPersonal: false,
  ownerUserId: null,
  kind: "application",
};

/** Each live token and its person; anything else reads as expired or unknown. */
const TOKENS = new Map([
  ["lw_at_member", "user_member"],
  ["lw_at_viewer", "user_viewer"],
]);

/** Who holds models:call in the project, read on every ask. */
let callers: Set<string>;
const asked: string[] = [];

const door = ApiRestCredentialsService.create({
  apiKeys: createApiFixture<ApiKeyApi>({}),
  authz: createApiFixture<AuthzApi>({
    hasProjectPermission: async ({ userId, projectId, permission }) => {
      asked.push(`${permission}:${userId}@${projectId}`);
      return projectId === PROJECT.id && permission === "models:call" && callers.has(userId);
    },
  }),
  featureFlags: createApiFixture<FeatureFlagApi>({}),
  cliProjects: {
    getCliAccessProject: async ({ authorization }) => {
      const userId = TOKENS.get(authorization.replace(/^Bearer /, ""));
      if (!userId) throw new ProjectInvalidCredentialsError();
      return { userId, organizationId: PROJECT.organizationId, project: PROJECT };
    },
  },
  organizations: { getSettings: () => Promise.reject(new Error("no organization read")) },
});

function ask(token: string, headers: Record<string, string> = {}) {
  return door.authenticateKey({
    request: new Request("http://localhost/api/gateway/v1/langwatch-models", {
      headers: { "x-auth-token": token, ...headers },
    }),
    permissions: ["models:call"],
  });
}

async function refusal(attempt: Promise<unknown>) {
  const error = await attempt.then(
    () => null,
    (thrown: unknown) => thrown,
  );
  if (!HandledError.isHandled(error)) throw new Error("the door admitted the token");
  return { code: error.code, status: error.httpStatus, scopeType: error.meta?.scopeType };
}

beforeEach(() => {
  callers = new Set(["user_member"]);
  asked.length = 0;
});

describe("a signed-in person's access token on a project route", () => {
  describe("given a person whose role holds models:call", () => {
    it("is admitted, asked at the token's own project", async () => {
      const credential = await ask("lw_at_member");

      expect(credential.organizationId).toBe("org_acme");
      expect(asked).toEqual(["models:call:user_member@project_acme"]);
    });
  });

  describe("given a member without models:call", () => {
    /** @scenario "A person without models:call is refused the LangWatch models list" */
    it("is refused 403 at the project", async () => {
      expect(await refusal(ask("lw_at_viewer"))).toEqual({
        code: "permission_denied",
        status: 403,
        scopeType: "project",
      });
    });
  });

  describe("given a person removed from the project after signing in", () => {
    /** @scenario "A person removed from the project is refused with the token they signed in with" */
    it("is refused on the next ask, the role read again rather than kept from sign-in", async () => {
      await ask("lw_at_member");
      callers.delete("user_member");

      expect((await refusal(ask("lw_at_member"))).code).toBe("permission_denied");
      expect(asked).toHaveLength(2);
    });
  });

  describe("given an expired or unknown token", () => {
    /** @scenario "An expired access token is refused the LangWatch models list" */
    it("is refused 401 before any permission is asked", async () => {
      expect(await refusal(ask("lw_at_expired"))).toMatchObject({
        code: "invalid_credentials",
        status: 401,
      });
      expect(asked).toEqual([]);
    });
  });

  describe("given a request naming another organization's project", () => {
    /** @scenario "An access token never reaches another organization's LangWatch models list" */
    it("still acts in the token's own project and organization", async () => {
      const credential = await ask("lw_at_member", { "x-project-id": "project_other_org" });

      expect(credential.organizationId).toBe("org_acme");
      expect(asked).toEqual(["models:call:user_member@project_acme"]);
    });
  });
});
