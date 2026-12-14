/**
 * A launch that names its models runs on them as a plan's picks; one that names none keeps today's.
 * @vitest-environment node
 * @see specs/scenarios/simulation-run-model-resolution.feature
 */
import {
  resolveRunModels,
  type QueueSimulationRunInput,
  type ScenarioExecutionPrefetchInput,
  type ScenarioApi,
  type ScenarioLaunchModels,
} from "@langwatch/scenario-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { ScenarioRunLaunchService } from "../scenario-run-launch.service.ts";

const STORED = { simulatorModel: "openai/stored-simulator", judgeModel: "openai/stored-judge" };
const NAMED: ScenarioLaunchModels = {
  simulatorModel: "openai/gpt-6-luna",
  judgeModel: "openai/gpt-6-luna",
};
const NAMED_WITH_TARGET: ScenarioLaunchModels = { ...NAMED, targetModel: "openai/gpt-6-luna" };

/** The launcher over steps whose prefetch resolves models with the real chain. */
function launch(models?: ScenarioLaunchModels) {
  const queued: QueueSimulationRunInput[] = [];
  const prefetched: ScenarioExecutionPrefetchInput[] = [];
  const steps = createApiFixture<
    Pick<ScenarioApi, "resolveRunParameters" | "prefetchExecution" | "queueSimulationRun">
  >({
    resolveRunParameters: async () => ({
      parameters: {},
      secretParameters: {},
      scenarioVersion: 1,
    }),
    prefetchExecution: async (input) => {
      prefetched.push(input);
      const { plan } = input;
      return {
        success: true,
        data: { scenario: { name: "Canary" } },
        resolvedModels: await resolveRunModels({
          plan: plan ?? {},
          scenario: STORED,
          resolveFeatureModel: async () => "openai/project-default",
        }),
      } as never;
    },
    queueSimulationRun: async (input) => {
      queued.push(input);
    },
  });
  const run = ScenarioRunLaunchService.create({ steps }).launch({
    projectId: "project_1",
    scenarioId: "scenario_1",
    target: { type: "prompt", referenceId: "prompt_1" },
    actor: undefined,
    ...(models ? { models } : {}),
  });
  return { queued, prefetched, run };
}

describe("given a scenario whose simulator and judge models are set", () => {
  describe("when a run is launched naming its models", () => {
    /** @scenario "A launch that names its models runs on them over the scenario's own" */
    it("resolves to the named models and records them as the plan's picks", async () => {
      const { queued, run } = launch(NAMED);
      await run;

      expect(queued[0]).toMatchObject({
        resolvedModels: NAMED,
        simulatorModel: NAMED.simulatorModel,
        judgeModel: NAMED.judgeModel,
      });
    });
  });

  describe("when a run is launched naming a target model too", () => {
    /** @scenario "A launch that names a target model runs a prompt target on it over the prompt's own" */
    it("hands the target model to the prefetch and records it on the queued run", async () => {
      const { queued, prefetched, run } = launch(NAMED_WITH_TARGET);
      await run;

      expect(prefetched[0]?.plan).toEqual(NAMED_WITH_TARGET);
      expect(queued[0]).toMatchObject({ resolvedModels: NAMED, targetModel: "openai/gpt-6-luna" });
    });
  });

  describe("when a run is launched naming no models", () => {
    /** @scenario "A launch that names no models keeps the scenario's own" */
    it("resolves to the scenario's models and records no plan pick", async () => {
      const { queued, run } = launch();
      await run;

      expect(queued[0]?.resolvedModels).toEqual(STORED);
      expect(queued[0]).not.toHaveProperty("simulatorModel");
      expect(queued[0]).not.toHaveProperty("judgeModel");
      expect(queued[0]).not.toHaveProperty("targetModel");
    });
  });
});
