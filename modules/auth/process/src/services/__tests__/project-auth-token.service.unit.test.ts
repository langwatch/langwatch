import type { ApiKeyApi, ResolvedApiKeyCredential } from "@langwatch/api-key-contract";
/**
 * The legacy `X-Auth-Token` check: the project a token names, counted per caller first.
 * @see specs/auth/auth-rest-family-mounted.feature
 */
import { PROJECT_KIND } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { ProjectAuthTokenService } from "../project-auth-token.service.ts";

const ACME: ResolvedApiKeyCredential = {
  type: "legacyProjectKey",
  project: {
    id: "project-1",
    name: "Acme",
    slug: "acme",
    teamId: "team-1",
    organizationId: "org-1",
    isPersonal: false,
    ownerUserId: null,
    kind: "application",
  },
};

function tokenCheck(resolved: ResolvedApiKeyCredential | null) {
  const counted: string[] = [];
  const service = ProjectAuthTokenService.create({
    apiKeys: createApiFixture<ApiKeyApi>({ findResolvedToken: async () => resolved }),
    rateLimiter: {
      check: async (key) => {
        counted.push(key);
        return { allowed: true };
      },
    },
  });

  return { service, counted };
}

describe("ProjectAuthTokenService", () => {
  describe("when a token names a project", () => {
    it("answers its slug, counted against the address the door resolved", async () => {
      const { service, counted } = tokenCheck(ACME);

      await expect(
        service.validateProjectAuthToken({ token: "tok", callerAddress: "198.51.100.11" }),
      ).resolves.toEqual({ projectSlug: "acme" });
      expect(counted).toEqual(["auth-validate:ip:198.51.100.11"]);
    });

    it("counts a caller with no resolved address as unknown rather than skipping the count", async () => {
      const { service, counted } = tokenCheck(ACME);

      await service.validateProjectAuthToken({ token: "tok", callerAddress: null });

      expect(counted).toEqual(["auth-validate:ip:unknown"]);
    });
  });

  /** ADR-272: the key may still send, and an SDK checks here that it may. */
  describe("when the token is a personal project's legacy key", () => {
    /** @scenario "PP13 A closed personal project's legacy project key only sends" */
    it("answers the slug alone", async () => {
      const { service } = tokenCheck({
        ...ACME,
        project: { ...ACME.project, isPersonal: true, ownerUserId: "olive" },
      });

      await expect(
        service.validateProjectAuthToken({ token: "tok", callerAddress: null }),
      ).resolves.toEqual({ projectSlug: "acme" });
    });
  });

  describe("when the request carries no token", () => {
    it("refuses with the handled 401 before counting anything", async () => {
      const { service, counted } = tokenCheck(ACME);

      await expect(
        service.validateProjectAuthToken({ token: undefined, callerAddress: null }),
      ).rejects.toMatchObject({ code: "missing_credentials", httpStatus: 401 });
      expect(counted).toEqual([]);
    });
  });

  /** ADR-177 decision 7: an aggregate accepts no key, its own stored one included. */
  describe("when the token names an aggregate project", () => {
    /** @scenario "The aggregate project cannot receive traces" */
    it("refuses with the aggregate's code and no slug", async () => {
      const { service } = tokenCheck({
        ...ACME,
        project: { ...ACME.project, kind: PROJECT_KIND.AGGREGATE },
      });

      await expect(
        service.validateProjectAuthToken({ token: "tok", callerAddress: null }),
      ).rejects.toMatchObject({ code: "aggregate_project_has_no_credential", httpStatus: 403 });
    });
  });

  describe("when the token names no project", () => {
    it("refuses with the handled 401", async () => {
      const { service } = tokenCheck(null);

      await expect(
        service.validateProjectAuthToken({ token: "tok", callerAddress: null }),
      ).rejects.toMatchObject({ code: "invalid_credentials", httpStatus: 401 });
    });
  });
});
