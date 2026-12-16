/**
 * A single run reads what its target agent declares before its parameters resolve.
 * @vitest-environment node
 * @see specs/scenarios/scenario-run-parameters.feature
 */
import type { AgentApi, AgentReferenceState } from "@langwatch/agent-contract";
import {
  resolveRunParameters,
  type QueueSimulationRunInput,
  type ScenarioApi,
  type ScenarioRunConfig,
} from "@langwatch/scenario-contract";
import { describe, expect, it } from "vitest";

import { ScenarioRunLaunchService } from "../scenario-run-launch.service.ts";

const PROJECT_ID = "project_1";
const SCENARIO_ID = "scenario_1";
const CONNECTOR_ID = "agent_connector";

const scenario: ScenarioRunConfig = {
  id: SCENARIO_ID,
  name: "Empty project",
  version: 3,
  situation: "The user opens a project and asks where the traces are",
  criteria: [],
  parameters: [],
};

const connector: AgentReferenceState = {
  id: CONNECTOR_ID,
  archivedAt: null,
  type: "connector",
  name: "Shop connector",
  parameters: [
    {
      name: "world",
      defaultValue: "no-recent-traces",
      options: ["no-recent-traces", "busy-project"],
    },
  ],
};

/** The launcher over steps that resolve with the real rules and queue into `queued`. */
function launcher(queued: QueueSimulationRunInput[]) {
  const steps: Pick<
    ScenarioApi,
    "resolveRunParameters" | "prefetchExecution" | "queueSimulationRun"
  > = {
    resolveRunParameters: async ({ values, targetDefinitions, targetLabel }) => {
      const resolved = await resolveRunParameters({
        scenarios: [scenario],
        values,
        targetDefinitions,
        targetLabel,
      });
      const forScenario = resolved.get(SCENARIO_ID);
      return {
        parameters: forScenario?.parameters ?? {},
        secretParameters: {},
        scenarioVersion: scenario.version,
      };
    },
    prefetchExecution: async () =>
      ({
        success: true,
        data: { scenario: { name: scenario.name } },
        resolvedModels: {},
      }) as never,
    queueSimulationRun: async (input) => {
      queued.push(input);
    },
  };
  const agents: Pick<AgentApi, "getReferenceStates"> = {
    getReferenceStates: async ({ ids }) => (ids.includes(CONNECTOR_ID) ? [connector] : []),
  };

  return ScenarioRunLaunchService.create({ steps, agents });
}

function launch(parameters?: Record<string, string>) {
  const queued: QueueSimulationRunInput[] = [];
  const run = launcher(queued).launch({
    projectId: PROJECT_ID,
    scenarioId: SCENARIO_ID,
    target: { type: "connector", referenceId: CONNECTOR_ID },
    actor: undefined,
    ...(parameters ? { parameters } : {}),
  });
  return { queued, run };
}

describe("given a run against a Scenario Connector that declares world", () => {
  describe("when the run supplies no value", () => {
    /** @scenario "A run against an authored agent reads the agent's default" */
    it("queues the run with the agent's default", async () => {
      const { queued, run } = launch();
      await run;

      expect(queued[0]?.parameters).toEqual({ world: "no-recent-traces" });
    });
  });

  describe("when the run supplies a name only the agent declares", () => {
    /** @scenario "A single run accepts a name only its target agent declares" */
    it("queues the run with the supplied value", async () => {
      const { queued, run } = launch({ world: "busy-project" });
      await run;

      expect(queued[0]?.parameters).toEqual({ world: "busy-project" });
    });
  });

  describe("when the run supplies a value outside the agent's options", () => {
    /** @scenario "A value outside an authored agent's options is refused" */
    it("is refused before anything is queued", async () => {
      const { queued, run } = launch({ world: "half-empty" });

      await expect(run).rejects.toMatchObject({ code: "scenario_parameter_option_invalid" });
      expect(queued).toEqual([]);
    });
  });

  describe("when the run supplies a name neither the scenario nor the agent declares", () => {
    /** @scenario "A single run refuses a name its target agent does not declare, naming it" */
    it("is refused with the agent named", async () => {
      const { queued, run } = launch({ region: "eu" });

      await expect(run).rejects.toMatchObject({
        code: "scenario_parameter_unknown",
        meta: { unknownKeys: ["region"], targetLabel: "Shop connector" },
      });
      expect(queued).toEqual([]);
    });
  });
});
