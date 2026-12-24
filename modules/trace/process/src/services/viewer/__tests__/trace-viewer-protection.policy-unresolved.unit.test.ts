/**
 * The fail-closed view says it is one, so a reader that must not act on it can wait instead.
 * @see modules/scenario/specs/scenario-grading-reader.feature
 */

import type { AuthzApi } from "@langwatch/authz-contract";
import {
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type DataPrivacyApi,
} from "@langwatch/data-privacy-contract";
import type { PlanProvider } from "@langwatch/entitlement-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { TraceViewerProtectionService } from "../../trace-viewer-protection.service.ts";

function serviceWith(getResolvedForProjects: DataPrivacyApi["getResolvedForProjects"]) {
  return TraceViewerProtectionService.create({
    authz: createApiFixture<AuthzApi>({ hasPermission: async () => true }),
    projects: createApiFixture<ProjectApi>({ findWithTeam: async () => null }),
    plans: createApiFixture<PlanProvider>({}),
    dataPrivacy: createApiFixture<DataPrivacyApi>({ getResolvedForProjects }),
    fallbackVisibilityDays: 30,
    logger: createTestLogger().logger,
  });
}

const read = { projectId: "project-1", userId: "user-1", publiclyShared: false };

describe("TraceViewerProtectionService.resolve", () => {
  describe("when the privacy policy cannot be resolved", () => {
    /** @scenario "Grading waits while the reporter's privacy policy cannot be resolved" */
    it("marks the fail-closed view as unresolved", async () => {
      const service = serviceWith(async () => {
        throw new Error("policy store unavailable");
      });

      await expect(service.resolve(read)).resolves.toMatchObject({
        canSeeCapturedInput: false,
        canSeeCapturedOutput: false,
        policyUnresolved: true,
      });
    });
  });

  describe("when the privacy policy resolves", () => {
    it("carries no unresolved mark", async () => {
      const service = serviceWith(async () => PLATFORM_DEFAULT_DATA_PRIVACY);

      expect((await service.resolve(read)).policyUnresolved).toBeUndefined();
    });
  });
});
