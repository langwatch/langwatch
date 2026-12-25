/**
 * @vitest-environment node
 * The project-keyed `/api/health/*` probes with a legacy project key.
 * @see modules/auth/specs/legacy-project-key-scope.feature
 * @see specs/ai-gateway/governance/personal-project-readers.feature
 */
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { AutomationApi } from "@langwatch/automation-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { LangyApi } from "@langwatch/langy-contract";
import { PLATFORM_HEALTH_DEFAULT_PROBE_MODEL } from "@langwatch/platform-health-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type { ScenarioApi } from "@langwatch/scenario-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import type { SuiteApi } from "@langwatch/suite-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { WorkflowApi } from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import { MemorySubsystemProbeChannel } from "../../channels/memory/memory.subsystem-probe.channel.ts";
import { PlatformHealthModule } from "../platform-health.app.ts";

const LEGACY_KEY = "legacy-project-key";
const FULL_ACCESS = "legacy_project_key_full_access";
const ENFORCED = "legacy_project_key_scope_enforced";

const SHARED_REFUSAL =
  "This legacy project key is limited to ingestion and the scopes enabled for its project. Create an API key with the permissions this call needs and send it instead.";
const PERSONAL_REFUSAL =
  "This is a personal project's own key, so it can only send traces, logs, metrics and tracked events. For anything else, create a personal key in Settings > API Keys and use that.";

const PROJECT = {
  id: "project-1",
  name: "Project",
  slug: "project",
  teamId: "team-1",
  organizationId: "org-1",
  isPersonal: false,
  ownerUserId: null,
  kind: "application",
};

async function probes({
  enabled,
  isPersonal = false,
}: {
  enabled: readonly string[];
  isPersonal?: boolean;
}) {
  const { logger, lines } = createTestLogger();
  const flagReads: string[] = [];
  const project = { ...PROJECT, isPersonal, ownerUserId: isPersonal ? "olive" : null };
  const canaries = MemorySubsystemProbeChannel.create({
    answer: () => new Response(JSON.stringify({ passed: true }), { status: 200 }),
  });
  const app = await PlatformHealthModule.create({
    dependencies: {
      automation: createApiFixture<AutomationApi>(),
      workflow: createApiFixture<WorkflowApi>(),
      projects: createApiFixture<ProjectApi>(),
      apiKeys: createApiFixture<ApiKeyApi>({
        findResolvedToken: async ({ token }) =>
          token === LEGACY_KEY ? { type: "legacyProjectKey", project } : null,
      }),
      scenarios: createApiFixture<ScenarioApi>(),
      suites: createApiFixture<SuiteApi>(),
      langy: createApiFixture<LangyApi>(),
      featureFlags: createApiFixture<FeatureFlagApi>({
        isEnabled: async (flag) => {
          flagReads.push(flag);
          return enabled.includes(flag);
        },
      }),
      // As authz answers a caller that names nobody: every personal project is closed to it.
      authorization: createApiFixture<AuthzApi>({
        findClosedPersonalProjects: async ({ asker, projectIds }) =>
          new Set(isPersonal && asker.type === "anonymous" ? projectIds : []),
      }),
    },
    config: { publicBaseUrl: undefined, probeModel: PLATFORM_HEALTH_DEFAULT_PROBE_MODEL },
    resources: { own: () => void 0, ownService: () => void 0 },
    channels: { canaries },
    secrets: new ScopedSecrets(async (_handle, build) => build(undefined)),
    legacyKeyLogger: logger,
  });

  return {
    canaries,
    flagReads,
    lines,
    probe: (check: "collector" | "evaluations" | "processor", key = LEGACY_KEY) =>
      app.probeWithProjectKey({ check, headers: { "x-auth-token": key }, signal: void 0 }),
    scenarios: () =>
      app.probeWithProjectKey({
        check: "scenarios",
        headers: { "x-auth-token": LEGACY_KEY },
        runPlanId: "plan-1",
      }),
  };
}

describe("a legacy project key on the project-keyed health probes", () => {
  describe("when its project is on no flag", () => {
    /** @scenario "The health probes run for an unenforced project's legacy key and log it" */
    it("runs a probe other than the collector and logs it outside its scopes", async () => {
      const { probe, canaries, lines } = await probes({ enabled: [] });

      const response = await probe("evaluations");

      expect(response.status).toBe(200);
      expect(canaries.requests()).toHaveLength(1);
      expect(lines.findLine("warn", "legacy project key outside its scopes")).toMatchObject({
        projectId: "project-1",
        route: "GET /api/health/evaluations",
        enforced: false,
      });
      expect(JSON.stringify(lines)).not.toContain(LEGACY_KEY);
    });
  });

  describe("when its project is enforced and not on the full-access flag", () => {
    /** @scenario "A legacy project key on an enforced project may run only the collector health probe" */
    it("runs the collector probe", async () => {
      const { probe, canaries } = await probes({ enabled: [ENFORCED] });

      const response = await probe("collector");

      expect(response.status).toBe(200);
      expect(canaries.requests().length).toBeGreaterThan(0);
    });

    /** @scenario "A legacy project key on an enforced project may run only the collector health probe" */
    /** @scenario "An enforced shared project's key is told of the scopes, not of a personal project" */
    it("refuses every other probe with the ingestion-only code, sending no canary", async () => {
      const { probe, scenarios, canaries } = await probes({ enabled: [ENFORCED] });

      for (const response of [
        await probe("evaluations"),
        await probe("processor"),
        await scenarios(),
      ]) {
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({
          code: "legacy_project_key_ingestion_only",
          message: SHARED_REFUSAL,
        });
      }
      expect(canaries.requests()).toEqual([]);
    });
  });

  describe("when its project is on the full-access flag", () => {
    /** @scenario "The health probes run for a legacy project key on the full-access flag" */
    it("runs a probe other than the collector", async () => {
      const { probe, canaries } = await probes({ enabled: [FULL_ACCESS, ENFORCED] });

      const response = await probe("evaluations");

      expect(response.status).toBe(200);
      expect(canaries.requests()).toHaveLength(1);
    });
  });

  describe("when its project is a personal one", () => {
    const EVERY_ACCESS = { enabled: [FULL_ACCESS], isPersonal: true };

    /** @scenario "PP13 A closed personal project's legacy project key only sends" */
    /** @scenario "PP13b With overseer access on, the legacy project key still only sends" */
    it("runs the collector probe", async () => {
      const { probe, canaries } = await probes(EVERY_ACCESS);

      const response = await probe("collector");

      expect(response.status).toBe(200);
      expect(canaries.requests().length).toBeGreaterThan(0);
    });

    /** @scenario "PP13 A closed personal project's legacy project key only sends" */
    /** @scenario "PP13b With overseer access on, the legacy project key still only sends" */
    /** @scenario "Every door tells a personal project's own key what it still does and what to use" */
    it("refuses every other probe before a flag is read, and starts nothing", async () => {
      const { probe, scenarios, canaries, flagReads } = await probes(EVERY_ACCESS);

      for (const response of [
        await probe("evaluations"),
        await probe("processor"),
        await scenarios(),
      ]) {
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({
          code: "legacy_project_key_ingestion_only",
          message: PERSONAL_REFUSAL,
        });
      }
      expect(canaries.requests()).toEqual([]);
      expect(flagReads).toEqual([]);
    });

    /** @scenario "Only the personal project's own key hears that the project is personal" */
    it("tells an unknown key nothing of the project", async () => {
      const { probe } = await probes(EVERY_ACCESS);

      const response = await probe("evaluations", "no-such-key");

      expect(response.status).toBe(401);
      expect(await response.text()).not.toMatch(/personal project|project-1/);
    });
  });
});
