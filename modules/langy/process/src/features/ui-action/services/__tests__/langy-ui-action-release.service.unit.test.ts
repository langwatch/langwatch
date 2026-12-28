/** @see modules/monitor/specs/online-evaluation-editor-filled-in-by-langy.feature */
import type { FeatureFlagApi, FrontendFeatureFlag } from "@langwatch/feature-flag-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { LangyUiActionReleaseService } from "../langy-ui-action-release.service.ts";

const PROJECT = {
  id: "project-1",
  name: "Demo",
  slug: "demo",
  teamId: "team-1",
  organizationId: "org-1",
  isPersonal: false,
  ownerUserId: null,
  kind: "application",
};
const FLAGS: FrontendFeatureFlag[] = ["release_online_evaluations_editor"];

const findClosed = (isEnabled: FeatureFlagApi["isEnabled"]) =>
  LangyUiActionReleaseService.create({
    featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled }),
    projects: createApiFixture<ProjectApi>({ findIdentity: async () => PROJECT }),
  }).findClosed({ flags: FLAGS, projectId: "project-1", userId: "user-1" });

describe("given a page family that waits for a rollout", () => {
  it("is open where the project's flag is on", async () => {
    const targets: unknown[] = [];
    await expect(
      findClosed(async (_, target) => {
        targets.push(target);
        return true;
      }),
    ).resolves.toEqual([]);
    expect(targets).toEqual([
      { kind: "project", userId: "user-1", projectId: "project-1", organizationId: "org-1" },
    ]);
  });

  it("is closed where the flag is off", async () => {
    await expect(findClosed(async () => false)).resolves.toEqual(FLAGS);
  });

  it("is closed when the flag cannot be read", async () => {
    await expect(
      findClosed(async () => {
        throw new Error("the flag store is away");
      }),
    ).resolves.toEqual(FLAGS);
  });
});
