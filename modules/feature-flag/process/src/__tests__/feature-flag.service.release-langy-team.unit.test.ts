/**
 * `release_langy_team_enabled` is team Langy's kill switch, on by default (ADR-232 decision 17),
 * resolved through the real service: on with no operator row, off by an override or a rule, and
 * off while its stored settings can't be read. Spec: specs/langy/team-conversation.feature.
 */
import { describe, expect, it, vi } from "vitest";

import {
  createFeatureFlagTestService,
  resolveTestFeatureFlagConfig,
} from "../app/__tests__/feature-flag.fixture.ts";

const RELEASE_LANGY_TEAM = "release_langy_team_enabled";
const DEFAULT_ON_FLAG = "release_trace_blob_offload";
const PROJECT = { kind: "project", projectId: "project-1", organizationId: "org-1" } as const;

/** The real service graph on a clock the test moves, so the cache windows can pass. */
function buildGraphOnClock() {
  let now = 0;
  const graph = createFeatureFlagTestService({
    config: resolveTestFeatureFlagConfig({ IS_SAAS: "true" }),
    now: () => now,
  });
  return {
    ...graph,
    advanceBy: (durationMs: number) => {
      now += durationMs;
    },
  };
}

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

  describe("given the flag settings can't be read", () => {
    /** @scenario "A flag marked off when unreadable resolves to off when the store cannot be read" */
    it("stays off for an organisation switched off by a rule read before", async () => {
      const graph = buildGraphOnClock();
      await graph.service.setRules({
        key: RELEASE_LANGY_TEAM,
        rules: [{ match: { organizationId: PROJECT.organizationId }, enabled: false }],
        lastEditedBy: "operator-1",
      });
      expect(await graph.service.isEnabled(RELEASE_LANGY_TEAM, PROJECT)).toBe(false);

      await graph.cache.delete(RELEASE_LANGY_TEAM);
      graph.advanceBy(5_000);
      vi.spyOn(graph.repository, "findByKey").mockRejectedValue(new Error("offline"));

      expect(await graph.service.isEnabled(RELEASE_LANGY_TEAM, PROJECT)).toBe(false);
      expect(await graph.service.isEnabled(RELEASE_LANGY_TEAM, PROJECT)).toBe(false);
    });

    /** @scenario "A flag marked off when unreadable resolves to off when the store cannot be read" */
    it("is off in a process that never read it, for an organisation with no rule", async () => {
      const graph = buildGraphOnClock();
      vi.spyOn(graph.repository, "findByKey").mockRejectedValue(new Error("offline"));

      expect(await graph.service.isEnabled(RELEASE_LANGY_TEAM, PROJECT)).toBe(false);
    });

    /** @scenario "A flag marked off when unreadable resolves to off when the store cannot be read" */
    it("leaves another default-on flag at its registry default", async () => {
      const graph = buildGraphOnClock();
      vi.spyOn(graph.repository, "findByKey").mockRejectedValue(new Error("offline"));

      expect(await graph.service.isEnabled(RELEASE_LANGY_TEAM, PROJECT)).toBe(false);
      expect(await graph.service.isEnabled(DEFAULT_ON_FLAG, PROJECT)).toBe(true);
    });

    /** @scenario "A flag marked off when unreadable resolves to off when the store cannot be read" */
    it("answers the install-wide env override first", async () => {
      const graph = createFeatureFlagTestService({
        config: resolveTestFeatureFlagConfig({ RELEASE_LANGY_TEAM_ENABLED: "1" }),
      });
      vi.spyOn(graph.repository, "findByKey").mockRejectedValue(new Error("offline"));

      expect(await graph.service.isEnabled(RELEASE_LANGY_TEAM, PROJECT)).toBe(true);
    });
  });
});
