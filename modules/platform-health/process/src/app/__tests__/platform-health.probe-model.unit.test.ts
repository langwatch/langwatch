import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { LangyApi } from "@langwatch/langy-contract";
import {
  type ScenarioApi,
  ScenarioRunStatus,
  simulationRunDataSchema,
  Verdict,
} from "@langwatch/scenario-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { suiteSchema, type SuiteApi } from "@langwatch/suite-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { platformHealthTestSetup } from "../../__tests__/testing.ts";
import { PlatformHealthModule } from "../platform-health.app.ts";

const PROJECT_ID = "project-1";
const PROBE_MODEL = "anthropic/claude-haiku-4-5";

const runPlan = suiteSchema.parse({
  id: "plan-1",
  projectId: PROJECT_ID,
  name: "Canary",
  slug: "canary",
  kind: "run_plan",
  description: null,
  scenarioIds: ["scenario-1"],
  scope: null,
  targets: [{ type: "prompt", referenceId: "prompt-1" }],
  repeatCount: 1,
  labels: [],
  simulatorModel: null,
  judgeModel: null,
  archivedAt: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
});

const judgedSuccess = simulationRunDataSchema.parse({
  scenarioId: "scenario-1",
  batchRunId: "batch-1",
  scenarioRunId: "run-1",
  status: ScenarioRunStatus.SUCCESS,
  results: { verdict: Verdict.SUCCESS, metCriteria: [], unmetCriteria: [] },
  messages: [],
  timestamp: 0,
  durationInMs: 0,
});

async function moduleWithProbeModel() {
  const turns: Parameters<LangyApi["startConversationTurn"]>[0][] = [];
  const launches: Parameters<ScenarioApi["launchRun"]>[0][] = [];
  const setup = platformHealthTestSetup({
    secrets: new ScopedSecrets(async (_handle, build) => build(undefined)),
  });
  const app = await PlatformHealthModule.create({
    ...setup,
    config: { ...setup.config, probeModel: PROBE_MODEL },
    dependencies: {
      ...setup.dependencies,
      apiKeys: createApiFixture<ApiKeyApi>({
        findResolvedToken: async () => ({
          type: "apiKey",
          apiKeyId: "key-1",
          userId: "owner-1",
          organizationId: "org-1",
          ingestSourceType: null,
          ingestionTemplateId: null,
          isStaffAccessKey: false,
          project: {
            id: PROJECT_ID,
            name: "Project",
            slug: "project",
            teamId: "team-1",
            organizationId: "org-1",
            isPersonal: false,
            ownerUserId: null,
            kind: "application",
          },
        }),
      }),
      scenarios: createApiFixture<ScenarioApi>({
        launchRun: async (input) => {
          launches.push(input);
          return {
            scheduled: true as const,
            setId: "on-platform",
            batchRunId: "batch-1",
            scenarioRunId: "run-1",
          };
        },
        findScenarioRunData: async () => judgedSuccess,
      }),
      suites: createApiFixture<SuiteApi>({
        listByIds: async () => [runPlan],
        list: async () => [runPlan],
      }),
      langy: createApiFixture<LangyApi>({
        getRestCaller: async () => ({ dark: false, projectId: PROJECT_ID, userId: "owner-1" }),
        getRestActor: async ({ userId }) => ({ user: { id: userId } }),
        startConversationTurn: async (input) => {
          turns.push(input);
          return { conversationId: "conv-1", turnId: "turn-1" };
        },
        awaitTurnSettlement: async () => ({
          kind: "settled",
          settlement: {
            succeeded: true,
            outcome: "completed",
            text: "Hello!",
            messageId: "message-1",
            parts: [{ type: "text", text: "Hello!" }],
            error: null,
          },
        }),
      }),
    },
  });
  return { app, turns, launches };
}

describe("given the module is configured with a non-default probe model", () => {
  describe("when the Langy canary probes", () => {
    it("starts its greeting turn on that model", async () => {
      const { app, turns } = await moduleWithProbeModel();

      await app.probeLangy({ actor: null, projectId: PROJECT_ID });

      expect(turns.map((turn) => turn.modelOverride)).toEqual([PROBE_MODEL]);
    });
  });

  describe("when the scenario canary probes", () => {
    it("launches its run with that model as simulator and judge", async () => {
      const { app, launches } = await moduleWithProbeModel();

      await app.probeWithProjectKey({
        check: "scenarios",
        headers: { "x-auth-token": "any-key" },
        runPlanId: "plan-1",
      });

      expect(launches.map((launch) => launch.models)).toEqual([
        { simulatorModel: PROBE_MODEL, judgeModel: PROBE_MODEL },
      ]);
    });
  });
});
