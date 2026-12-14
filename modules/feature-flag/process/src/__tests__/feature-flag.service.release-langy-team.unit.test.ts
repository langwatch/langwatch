/**
 * `release_langy_team_enabled` is team Langy's kill switch, on by default (ADR-232 decision 17),
 * resolved through the real service with no operator row; only an override turns it off.
 * Spec: specs/langy/team-conversation.feature.
 */
import { describe, expect, it } from "vitest";

import {
  createFeatureFlagTestService,
  resolveTestFeatureFlagConfig,
} from "../app/__tests__/feature-flag.fixture.ts";

const RELEASE_LANGY_TEAM = "release_langy_team_enabled";
const PROJECT = { kind: "project", projectId: "project-1", organizationId: "org-1" } as const;

function buildService(environment: Record<string, string> = {}) {
  return createFeatureFlagTestService({
    config: resolveTestFeatureFlagConfig(environment),
  }).service;
}

describe("the release_langy_team_enabled kill switch", () => {
  describe("given a project nobody has switched team Langy off for", () => {
    /** @scenario "Team Langy's kill switch is on by default" */
    it("is on for LangWatch Cloud", async () => {
      const service = buildService({ IS_SAAS: "true" });

      expect(await service.isEnabled(RELEASE_LANGY_TEAM, PROJECT)).toBe(true);
    });

    /** @scenario "Team Langy's kill switch is on by default" */
    it("is on for a self-hosted install", async () => {
      const service = buildService();

      expect(await service.isEnabled(RELEASE_LANGY_TEAM, PROJECT)).toBe(true);
    });
  });

  describe("given an install that switches team Langy off", () => {
    /** @scenario "Team Langy's kill switch is on by default" */
    it("is off everywhere on that install", async () => {
      const service = buildService({ RELEASE_LANGY_TEAM_ENABLED: "0" });

      expect(await service.isEnabled(RELEASE_LANGY_TEAM, PROJECT)).toBe(false);
    });
  });
});
