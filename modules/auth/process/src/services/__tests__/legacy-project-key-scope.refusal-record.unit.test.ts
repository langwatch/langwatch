/**
 * A personal project's own old key, refused, is remembered for its owner's notice; the refusal
 * itself is the same whether or not remembering it works.
 * @see modules/project/specs/legacy-key-refusal-notice.feature
 */
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  LEGACY_PROJECT_KEY_SCOPE_ENFORCED_FLAG_KEY,
  type FeatureFlagApi,
} from "@langwatch/feature-flag-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { LegacyProjectKeyScopeService } from "../legacy-project-key-scope.service.ts";

const PROJECT = { id: "project-1", organizationId: "org-1" };
const ROUTE = "POST /api/scenario-events";

function scope({
  closed,
  enforced = false,
  record,
}: {
  closed: boolean;
  enforced?: boolean;
  record: ApiKeyApi["recordLegacyKeyRefusal"];
}) {
  const { logger, lines } = createTestLogger();
  const service = LegacyProjectKeyScopeService.create({
    authz: createApiFixture<AuthzApi>({
      findClosedPersonalProjects: async ({ projectIds }) => new Set(closed ? projectIds : []),
    }),
    featureFlags: createApiFixture<FeatureFlagApi>({
      isEnabled: async (flag) => enforced && flag === LEGACY_PROJECT_KEY_SCOPE_ENFORCED_FLAG_KEY,
    }),
    refusals: createApiFixture<ApiKeyApi>({ recordLegacyKeyRefusal: record }),
    logger,
  });

  return { service, lines };
}

describe("given a personal project's own old key", () => {
  describe("when it asks for something beyond ingestion", () => {
    it("is refused and the refusal is passed on to be remembered", async () => {
      const recorded: unknown[] = [];
      const { service } = scope({
        closed: true,
        record: async (input) => void recorded.push(input),
      });

      await expect(
        service.assertHolds({ project: PROJECT, permission: "scenarios:create", route: ROUTE }),
      ).rejects.toMatchObject({ code: "legacy_project_key_ingestion_only" });
      expect(recorded).toEqual([{ projectId: "project-1" }]);
    });
  });

  describe("when remembering the refusal fails", () => {
    /** @scenario "The refusal is unchanged when remembering it fails" */
    it("is refused with the same error and the failure is only logged", async () => {
      const { service, lines } = scope({
        closed: true,
        record: async () => {
          throw new Error("database is down");
        },
      });

      await expect(
        service.assertHolds({ project: PROJECT, permission: "prompts:view", route: ROUTE }),
      ).rejects.toMatchObject({
        code: "legacy_project_key_ingestion_only",
        httpStatus: 403,
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(lines.findLine("error", "a legacy key refusal was not recorded")).toBeDefined();
    });
  });

  describe("when a route that names the project refuses it", () => {
    /** @scenario "A refusal of a route that names its project is remembered too" */
    it("is passed on to be remembered, and a reachability probe remembers nothing", async () => {
      const recorded: unknown[] = [];
      const { service } = scope({
        closed: true,
        record: async (input) => void recorded.push(input),
      });

      await expect(
        service.holds({ project: PROJECT, permission: "prompts:view", route: ROUTE }),
      ).resolves.toBe(false);
      expect(recorded).toEqual([]);
      await expect(
        service.holds({
          project: PROJECT,
          permission: "prompts:view",
          route: ROUTE,
          rememberRefusal: true,
        }),
      ).resolves.toBe(false);
      expect(recorded).toEqual([{ projectId: "project-1" }]);
    });
  });

  describe("when only ingestion is asked", () => {
    it("holds it and nothing is remembered", async () => {
      const recorded: unknown[] = [];
      const { service } = scope({
        closed: true,
        record: async (input) => void recorded.push(input),
      });

      await service.assertHolds({ project: PROJECT, permission: "traces:create", route: ROUTE });
      expect(recorded).toEqual([]);
    });
  });
});

describe("given a shared project whose old key is refused because its scope is enforced", () => {
  /** @scenario "Only the refusal of a personal project's own old key is remembered" */
  it("is refused and nothing is remembered", async () => {
    const recorded: unknown[] = [];
    const { service } = scope({
      closed: false,
      enforced: true,
      record: async (input) => void recorded.push(input),
    });

    await expect(
      service.assertHolds({ project: PROJECT, permission: "scenarios:create", route: ROUTE }),
    ).rejects.toMatchObject({ code: "legacy_project_key_ingestion_only" });
    expect(recorded).toEqual([]);
  });
});
