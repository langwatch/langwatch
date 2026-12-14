/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-results.feature
 */
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import {
  EvaluationEditorFlagService,
  ONLINE_EVALUATIONS_EDITOR_FLAG,
} from "../evaluation-editor-flag.service.ts";

const STORE_DOWN = new Error("flag store is down");

function flagService({
  organizationId = "organization_1",
  enabled = true,
}: {
  /** null: the project belongs to no organization. */
  organizationId?: string | null | Error;
  enabled?: boolean | Error;
}) {
  return EvaluationEditorFlagService.create({
    flags: createApiFixture<FeatureFlagApi>({
      isEnabled: async (flagKey) => {
        if (enabled instanceof Error) throw enabled;
        return enabled && flagKey === ONLINE_EVALUATIONS_EDITOR_FLAG;
      },
    }),
    projects: createApiFixture<ProjectApi>({
      findOrganizationId: async () => {
        if (organizationId instanceof Error) throw organizationId;
        return organizationId ?? undefined;
      },
    }),
  });
}

describe("EvaluationEditorFlagService.isOnStrictly()", () => {
  describe("when the flag answers", () => {
    it("reads on and off as the flag says", async () => {
      await expect(flagService({ enabled: true }).isOnStrictly("project_1")).resolves.toBe(true);
      await expect(flagService({ enabled: false }).isOnStrictly("project_1")).resolves.toBe(false);
    });
  });

  describe("when the project has no organization", () => {
    it("reads off without asking the flag", async () => {
      const service = flagService({ organizationId: null, enabled: STORE_DOWN });
      await expect(service.isOnStrictly("project_1")).resolves.toBe(false);
    });
  });

  describe("when a lookup fails", () => {
    /** @scenario "A flag that cannot be read fails the read instead of calling it off" */
    it("lets the flag's or the project's own error through", async () => {
      await expect(flagService({ enabled: STORE_DOWN }).isOnStrictly("project_1")).rejects.toBe(
        STORE_DOWN,
      );
      await expect(
        flagService({ organizationId: STORE_DOWN }).isOnStrictly("project_1"),
      ).rejects.toBe(STORE_DOWN);
    });

    it("still reads a failure as off on the lenient path runs use", async () => {
      await expect(flagService({ enabled: STORE_DOWN }).isOn("project_1")).resolves.toBe(false);
    });
  });
});
