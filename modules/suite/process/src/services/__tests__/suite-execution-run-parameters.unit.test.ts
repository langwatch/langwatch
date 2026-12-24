import {
  resolveRunParameters,
  type QueueSimulationRunInput,
  type ScenarioApi,
} from "@langwatch/scenario-contract";
/**
 * @vitest-environment node
 * @see specs/scenarios/scenario-run-parameters.feature
 */
import { suiteRunParametersSchema, type SuiteRunParameters } from "@langwatch/suite-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { SuiteExecutionService } from "../suite-execution.service.ts";

const scenarioId = "scenario_refund";

/** Delegates to the real parameter-resolution rules, with no encryption. */
function declaringScenarios(queued: QueueSimulationRunInput[]): ScenarioApi {
  return createApiFixture<ScenarioApi>({
    resolveRunParametersForScenarios: async ({ scenarios, values }) => {
      const resolved = await resolveRunParameters({ scenarios, values });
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

function execute(
  runParameters: Record<string, unknown>,
  tracking: { queued: QueueSimulationRunInput[]; started: boolean },
  parameters?: SuiteRunParameters,
): Promise<unknown> {
  const service = SuiteExecutionService.create({
    commands: {
      startSuiteRun: async () => {
        tracking.started = true;
      },
      completeSuiteRunItem: async () => {},
    },
    scenarios: declaringScenarios(tracking.queued),
  });

  return service.execute({
    suiteId: `suite-${Math.random().toString(36).slice(2)}`,
    projectId: `project-${Math.random().toString(36).slice(2)}`,
    activeScenarioIds: [scenarioId],
    scenarioNames: new Map([[scenarioId, "Refund flow"]]),
    scenarioVersions: new Map([[scenarioId, 2]]),
    scenarioConfigs: [
      {
        id: scenarioId,
        name: "Refund flow",
        version: 2,
        situation: "A customer asks for a refund",
        criteria: [],
        parameters: [{ name: "account_tier", defaultValue: "gold" }, { name: "customers" }],
      },
    ],
    activeTargets: [{ type: "http", referenceId: "agent-1", runParameters }] as never,
    ...(parameters ? { parameters } : {}),
    repeatCount: 1,
    skippedArchived: { scenarios: [], targets: [] },
    idempotencyKey: `idem-${Math.random().toString(36).slice(2)}`,
    simulatorModel: null,
    judgeModel: null,
  });
}

describe("given a target override no scenario in the run declares", () => {
  /** @scenario "A target override no scenario in the run declares is refused" */
  it("rejects the run before anything is scheduled", async () => {
    const tracking: { queued: QueueSimulationRunInput[]; started: boolean } = {
      queued: [],
      started: false,
    };

    await expect(execute({ seats: 12 }, tracking)).rejects.toMatchObject({
      code: "scenario_parameter_unknown",
    });

    expect(tracking.started).toBe(false);
    expect(tracking.queued).toHaveLength(0);
  });
});

describe("given a suite run whose values carry a list of objects", () => {
  /** @scenario "A suite run carries an object value to each scenario run unchanged" */
  it("accepts the list and queues the scenario run with it as sent", async () => {
    const customers = [
      { name: "Anna", loyalty_tier: "gold" },
      { name: "Ben", referredBy: { $ref: "customers[0].id" } },
    ];
    const tracking: { queued: QueueSimulationRunInput[]; started: boolean } = {
      queued: [],
      started: false,
    };

    const values = suiteRunParametersSchema.parse({ customers });
    await execute({}, tracking, values);

    expect(tracking.queued).toHaveLength(1);
    expect(tracking.queued[0]?.parameters).toEqual({ account_tier: "gold", customers });
  });
});
