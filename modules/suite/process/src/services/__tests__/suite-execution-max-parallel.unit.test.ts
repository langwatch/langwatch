/**
 * How the execution port starts a suite run with a max parallel runs, beside one without.
 * Spec: modules/suite/specs/suite-run-max-parallel.feature
 */
import type { QueueSimulationRunInput, ScenarioApi } from "@langwatch/scenario-contract";
import type { StartSuiteRunCommandData, SuiteTarget } from "@langwatch/suite-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { SuiteExecutionService } from "../suite-execution.service.ts";
import type { SuiteRunTeardownResolver } from "../suite-run-teardown.service.ts";

const AGENT: SuiteTarget = { type: "http", referenceId: "agent_1" };
const OTHER_AGENT: SuiteTarget = { type: "http", referenceId: "agent_2" };

function harness(resolveTeardowns?: SuiteRunTeardownResolver) {
  const started: StartSuiteRunCommandData[] = [];
  const queued: QueueSimulationRunInput[] = [];
  const service = SuiteExecutionService.create({
    commands: {
      startSuiteRun: async (data) => {
        started.push(data);
      },
      completeSuiteRunItem: async () => {},
    },
    scenarios: createApiFixture<ScenarioApi>({
      resolveRunParametersForScenarios: async (input) =>
        input.scenarios.map((scenario) => ({
          scenarioId: scenario.id,
          scenarioVersion: 1,
          parameters: { tier: "gold" },
          secretParameters: {},
        })),
      assertSimulationRunAllowed: async () => {},
      queueSimulationRun: async (input) => {
        queued.push(input);
      },
    }),
    ...(resolveTeardowns ? { resolveTeardowns } : {}),
  });
  return { service, started, queued };
}

type ExecuteInput = Parameters<SuiteExecutionService["execute"]>[0];

/** Two scenarios against two agents, each pairing twice. */
function request(overrides: Partial<ExecuteInput> = {}): ExecuteInput {
  const activeScenarioIds = ["scenario_1", "scenario_2"];
  return {
    suiteId: "suite_1",
    projectId: "project_1",
    activeScenarioIds,
    scenarioNames: new Map(activeScenarioIds.map((id) => [id, `Scenario ${id}`])),
    scenarioVersions: new Map(activeScenarioIds.map((id) => [id, 1])),
    scenarioConfigs: activeScenarioIds.map((id) => ({
      id,
      name: `Scenario ${id}`,
      version: 1,
      situation: "A situation",
      criteria: [],
      parameters: {},
    })),
    activeTargets: [AGENT, OTHER_AGENT],
    repeatCount: 2,
    skippedArchived: { scenarios: [], targets: [] },
    idempotencyKey: "request_1",
    ...overrides,
  };
}

describe("SuiteExecutionService, max parallel runs", () => {
  describe("given no max", () => {
    /** @scenario "With no max, every run is queued at once" */
    it("queues every run straight away and starts with no order of runs", async () => {
      const { service, started, queued } = harness();

      const result = await service.execute(request());

      expect(queued).toHaveLength(8);
      expect(started[0]).not.toHaveProperty("maxParallelPlan");
      expect(result.jobCount).toBe(8);
    });
  });

  describe("given a max", () => {
    /** @scenario "With a max, only that many runs are queued" */
    it("queues nothing itself and starts with the max and every run, whole", async () => {
      const { service, started, queued } = harness();

      const result = await service.execute(request({ maxParallel: 2, note: "seeded data" }));

      expect(queued).toEqual([]);
      expect(started[0]?.maxParallelPlan?.maxParallel).toBe(2);
      expect(started[0]?.maxParallelPlan?.runs).toHaveLength(8);
      expect(started[0]?.maxParallelPlan?.runs[0]).toMatchObject({
        projectId: "project_1",
        scenarioId: "scenario_1",
        batchRunId: result.batchRunId,
        setId: result.setId,
        target: { type: "http", referenceId: "agent_1" },
        parameters: { tier: "gold" },
        note: "seeded data",
      });
    });

    /** @scenario "With a max, only that many runs are queued" */
    it("answers every run it will queue, under the ids the start carries", async () => {
      const { service, started } = harness();

      const result = await service.execute(request({ maxParallel: 1 }));

      expect(result.jobCount).toBe(8);
      expect(result.items.map((item) => item.scenarioRunId)).toEqual(
        started[0]?.maxParallelPlan?.runs.map((run) => run.scenarioRunId),
      );
    });

    /** @scenario "Repeats and several targets go in plan order" */
    it("orders the runs scenario by scenario, each target in turn, each repeat in turn", async () => {
      const { service, started } = harness();

      await service.execute(request({ maxParallel: 1 }));

      const runs = started[0]?.maxParallelPlan?.runs ?? [];
      expect(runs.map((run) => `${run.scenarioId}:${run.target.referenceId}`)).toEqual([
        "scenario_1:agent_1",
        "scenario_1:agent_1",
        "scenario_1:agent_2",
        "scenario_1:agent_2",
        "scenario_2:agent_1",
        "scenario_2:agent_1",
        "scenario_2:agent_2",
        "scenario_2:agent_2",
      ]);
      expect(new Set(runs.map((run) => run.scenarioRunId)).size).toBe(8);
    });

    /** @scenario "A run holds its slot until its teardown reported" */
    it("marks the runs against a target that declares a teardown, and only those", async () => {
      const { service, started } = harness(async () => new Set(["agent_1"]));

      await service.execute(request({ maxParallel: 1 }));

      const runs = started[0]?.maxParallelPlan?.runs ?? [];
      expect(runs.map((run) => `${run.target.referenceId}:${run.teardown === true}`)).toEqual([
        "agent_1:true",
        "agent_1:true",
        "agent_2:false",
        "agent_2:false",
        "agent_1:true",
        "agent_1:true",
        "agent_2:false",
        "agent_2:false",
      ]);
    });
  });
});
