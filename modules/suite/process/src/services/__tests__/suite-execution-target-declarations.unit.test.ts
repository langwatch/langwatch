/**
 * A suite run checks and fills each target's values with what that target's own agent declares.
 * @vitest-environment node
 * @see specs/scenarios/scenario-run-parameters.feature
 */
import {
  resolveRunParameters,
  type QueueSimulationRunInput,
  type RunTargetDeclarations,
  type ScenarioApi,
  type ScenarioParameterDefinition,
} from "@langwatch/scenario-contract";
import type { SuiteTarget } from "@langwatch/suite-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { SuiteExecutionService } from "../suite-execution.service.ts";

const scenarioId = "scenario_traces";

/** Delegates to the real parameter-resolution rules, with no encryption. */
function declaringScenarios(queued: QueueSimulationRunInput[]): ScenarioApi {
  return createApiFixture<ScenarioApi>({
    resolveRunParametersForScenarios: async ({
      scenarios,
      values,
      targetDefinitions,
      targetFixtureTypes,
      targetLabel,
    }) => {
      const resolved = await resolveRunParameters({
        scenarios,
        values,
        targetDefinitions,
        targetFixtureTypes,
        targetLabel,
      });
      return [...resolved].map(([id, value]) => ({
        scenarioId: id,
        parameters: value.parameters,
        secretParameters: value.secretParameters,
        scenarioVersion: 1,
      }));
    },
    assertSimulationRunAllowed: async () => {},
    queueSimulationRun: async (input) => {
      queued.push(input);
    },
  });
}

const connector: SuiteTarget = { type: "connector", referenceId: "agent_connector" };
const http: SuiteTarget = { type: "http", referenceId: "agent_http" };

const declarations = new Map<string, RunTargetDeclarations>([
  [
    "agent_connector",
    {
      targetDefinitions: [
        {
          name: "world",
          defaultValue: "no-recent-traces",
          options: ["no-recent-traces", "busy-project"],
        },
      ],
      targetLabel: "Shop connector",
    },
  ],
  ["agent_http", { targetDefinitions: [], targetLabel: "Shop API" }],
]);

function execute({
  activeTargets,
  queued,
  targetDeclarations = declarations,
  parameters = [],
}: {
  activeTargets: SuiteTarget[];
  queued: QueueSimulationRunInput[];
  targetDeclarations?: ReadonlyMap<string, RunTargetDeclarations>;
  parameters?: ScenarioParameterDefinition[];
}) {
  const service = SuiteExecutionService.create({
    commands: { startSuiteRun: async () => {}, completeSuiteRunItem: async () => {} },
    scenarios: declaringScenarios(queued),
  });

  return service.execute({
    suiteId: `suite-${Math.random().toString(36).slice(2)}`,
    projectId: "project_1",
    activeScenarioIds: [scenarioId],
    scenarioNames: new Map([[scenarioId, "Empty project"]]),
    scenarioVersions: new Map([[scenarioId, 1]]),
    scenarioConfigs: [
      {
        id: scenarioId,
        name: "Empty project",
        version: 1,
        situation: "The user asks where the traces are",
        criteria: [],
        parameters,
      },
    ],
    activeTargets,
    targetDeclarations,
    repeatCount: 1,
    skippedArchived: { scenarios: [], targets: [] },
    idempotencyKey: `idem-${Math.random().toString(36).slice(2)}`,
    simulatorModel: null,
    judgeModel: null,
  });
}

describe("given a run against a Scenario Connector that declares world and an HTTP agent that does not", () => {
  describe("when the run supplies no value", () => {
    /** @scenario "A suite run fills each target with its own agent's defaults" */
    it("queues the connector's runs with its default and the HTTP agent's with none", async () => {
      const queued: QueueSimulationRunInput[] = [];

      await execute({ activeTargets: [connector, http], queued });

      const byTarget = new Map(queued.map((run) => [run.target.referenceId, run.parameters]));
      expect(byTarget.get("agent_connector")).toEqual({ world: "no-recent-traces" });
      expect(byTarget.get("agent_http")).toEqual({});
    });
  });

  describe("when the HTTP target carries a value for world", () => {
    /** @scenario "A suite run checks each target's names against its own agent" */
    it("is refused naming the HTTP agent, before anything is queued", async () => {
      const queued: QueueSimulationRunInput[] = [];

      await expect(
        execute({
          activeTargets: [connector, { ...http, runParameters: { world: "busy-project" } }],
          queued,
        }),
      ).rejects.toMatchObject({
        code: "scenario_parameter_unknown",
        meta: { unknownKeys: ["world"], targetLabel: "Shop API" },
      });
      expect(queued).toEqual([]);
    });
  });
});

describe("given a run against a connector declaring a users fixture type and an HTTP agent that does not", () => {
  describe("when the scenario's users fixture leaves out the role", () => {
    /** @scenario "A suite run fills each target's fixture defaults" */
    it("queues the connector's run with the role default and the HTTP agent's untouched", async () => {
      const queued: QueueSimulationRunInput[] = [];
      const users = {
        name: "users",
        list: true,
        schema: {
          type: "object" as const,
          properties: { role: { type: "string" as const, default: "MEMBER" } },
        },
      };

      await execute({
        activeTargets: [connector, http],
        queued,
        targetDeclarations: new Map<string, RunTargetDeclarations>([
          ["agent_connector", { targetFixtureTypes: [users], targetLabel: "Shop connector" }],
          ["agent_http", { targetLabel: "Shop API" }],
        ]),
        parameters: [{ name: "users", defaultValue: [{ email: "anna@shop.test" }] }],
      });

      const byTarget = new Map(queued.map((run) => [run.target.referenceId, run.parameters]));
      expect(byTarget.get("agent_connector")).toEqual({
        users: [{ email: "anna@shop.test", role: "MEMBER" }],
      });
      expect(byTarget.get("agent_http")).toEqual({ users: [{ email: "anna@shop.test" }] });
    });
  });
});
