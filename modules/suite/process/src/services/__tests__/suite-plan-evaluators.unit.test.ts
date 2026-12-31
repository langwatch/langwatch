/**
 * @vitest-environment node
 * @see specs/suites/test-suites.feature
 */
import type { AgentApi } from "@langwatch/agent-contract";
import type { EvaluatorApi, EvaluatorWithFields } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { PromptApi } from "@langwatch/prompt-contract";
import type {
  EvaluatorAttachment,
  Scenario,
  ScenarioApi,
  ScenarioTestSuite,
} from "@langwatch/scenario-contract";
import type { RunPlanConfigInput } from "@langwatch/suite-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { beforeEach, describe, expect, it } from "vitest";

import type { SuiteExecution } from "../../app/suite.app.ts";
import { MemorySuiteDatabase } from "../../repositories/memory/memory.suite.database.ts";
import { MemorySuiteRepository } from "../../repositories/memory/memory.suite.repository.ts";
import { SuiteService } from "../suite.service.ts";

const projectId = "project-1";

function savedEvaluator(id: string): EvaluatorWithFields {
  return {
    id,
    projectId,
    name: id,
    slug: id,
    type: "evaluator",
    config: null,
    workflowId: null,
    copiedFromEvaluatorId: null,
    archivedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    fields: [{ identifier: "output", type: "str" }],
    outputFields: [],
  };
}

function attachment(evaluatorId: string): EvaluatorAttachment {
  return {
    id: `attachment-${evaluatorId}`,
    evaluatorId,
    required: true,
    mappings: {
      output: { type: "source", sourceId: "conversation", path: ["last_agent_message"] },
    },
  };
}

const config: RunPlanConfigInput = {
  scope: { mode: "scenarios" },
  targets: [{ type: "http", referenceId: "agent-1" }],
  scenarioIds: ["scenario-1"],
};

function archivedTestSuite(evaluators: EvaluatorAttachment[]): ScenarioTestSuite {
  return {
    id: "suite-1",
    projectId,
    name: "Checkout",
    slug: "checkout",
    description: null,
    scenarioIds: [],
    targets: [],
    repeatCount: 1,
    labels: [],
    simulatorModel: null,
    judgeModel: null,
    kind: "test_suite",
    scope: null,
    fields: [],
    evaluators,
    archivedAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

let database: MemorySuiteDatabase;
let service: SuiteService;
let testSuites: ScenarioTestSuite[];
let filed: Scenario[];
let movedFields: EvaluatorWithFields["fields"] | undefined;

function filedScenario(testSuiteId: string): Scenario {
  return {
    id: "scenario-1",
    projectId,
    name: "Checkout",
    situation: "",
    criteria: [],
    labels: [],
    parameters: {},
    simulatorModel: null,
    judgeModel: null,
    maxTurns: null,
    minTurns: null,
    fields: {},
    callerVoice: null,
    testSuiteId,
    version: 1,
    lastUpdatedById: null,
    archivedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

beforeEach(() => {
  database = MemorySuiteDatabase.create();
  testSuites = [];
  filed = [];
  movedFields = undefined;
  const references = async ({ ids }: { ids: string[] }) =>
    ids.map((id) => ({ id, archivedAt: null }));
  service = SuiteService.create({
    featureFlags: createApiFixture<FeatureFlagApi>({}),
    repository: MemorySuiteRepository.create({ database }),
    scenarios: createApiFixture<ScenarioApi>({
      findTestSuite: async () => null,
      list: async () => filed,
      listTestSuites: async ({ includeArchived }) =>
        testSuites.filter((suite) => includeArchived || !suite.archivedAt),
      getReferenceStates: references,
      resolveRunParametersForScenarios: async () => [],
      getRunConfigs: async ({ ids }) =>
        ids.map((id) => ({
          id,
          name: id,
          version: 1,
          situation: "",
          criteria: [],
          parameters: {},
        })),
    }),
    agents: createApiFixture<AgentApi>({
      getReferenceStates: references,
      getNamesByIds: async ({ ids }) => ids.map((id) => ({ id, name: id })),
    }),
    prompts: createApiFixture<PromptApi>({}),
    evaluators: createApiFixture<EvaluatorApi>({
      getAllWithFields: async () => [savedEvaluator("evaluator-1")],
      findByIdWithFields: async ({ id }) =>
        id === "evaluator-1"
          ? { ...savedEvaluator("evaluator-1"), ...(movedFields && { fields: movedFields }) }
          : undefined,
    }),
    execution: createApiFixture<SuiteExecution>({
      execute: async (input) => ({
        batchRunId: "batch-1",
        setId: `suiteset_${input.suiteId}`,
        jobCount: 1,
        skippedArchived: input.skippedArchived,
        items: [],
      }),
    }),
    generateId: () => "plan-1",
  });
});

function runPlan(evaluators: EvaluatorAttachment[]) {
  return service.runPlan({
    projectId,
    organizationId: "org-1",
    name: "Nightly",
    config: { ...config, evaluators },
    idempotencyKey: "idem-1",
  });
}

describe("a run plan's own evaluators", () => {
  describe("when a run sends evaluators the project holds", () => {
    it("stores them on the plan it joins", async () => {
      const result = await runPlan([attachment("evaluator-1")]);

      expect(database.planEvaluators.get(result.suiteId)).toEqual([attachment("evaluator-1")]);
    });
  });

  describe("when a run sends an evaluator the project does not hold", () => {
    it("refuses before any plan is written", async () => {
      await expect(runPlan([attachment("evaluator-gone")])).rejects.toMatchObject({
        code: "suite_evaluator_not_found",
      });
      expect(database.plans.size).toBe(0);
    });
  });

  describe("when a run sends an evaluator whose required input has no mapping", () => {
    it("refuses the run before any plan is written", async () => {
      await expect(runPlan([{ ...attachment("evaluator-1"), mappings: {} }])).rejects.toMatchObject(
        {
          code: "suite_evaluator_mappings_missing",
          meta: { evaluatorId: "evaluator-1", suiteId: "", inputs: ["output"] },
        },
      );
      expect(database.plans.size).toBe(0);
    });
  });

  describe("when a stored plan's evaluator lost a required mapping", () => {
    it("refuses the next run that joins the plan, naming it", async () => {
      const { suiteId } = await runPlan([attachment("evaluator-1")]);
      database.planEvaluators.set(suiteId, [{ ...attachment("evaluator-1"), mappings: {} }]);

      await expect(
        service.runPlan({
          projectId,
          organizationId: "org-1",
          name: "Nightly",
          config,
          idempotencyKey: "idem-2",
        }),
      ).rejects.toMatchObject({
        code: "suite_evaluator_mappings_missing",
        meta: { suiteId },
      });
    });
  });

  describe("when a plan is updated", () => {
    it("writes the evaluators it sends", async () => {
      const { suiteId } = await runPlan([]);

      await service.update({ id: suiteId, projectId, evaluators: [attachment("evaluator-1")] });

      expect(database.planEvaluators.get(suiteId)).toEqual([attachment("evaluator-1")]);
    });

    /** @scenario "A run plan takes evaluators but no fields" */
    it("refuses fields, which only a test suite declares", async () => {
      const { suiteId } = await runPlan([]);

      await expect(
        service.update({
          id: suiteId,
          projectId,
          fields: [{ identifier: "golden", type: "text" }],
        }),
      ).rejects.toMatchObject({ code: "validation_error" });
    });
  });
});

describe("the evaluators one run carries", () => {
  describe("when the run's test suite is archived and its plan attaches its own", () => {
    /** @scenario "A run's evaluators are its test suite's, then its plan's own, each listed once" */
    /** @scenario "A run plan carries its own evaluators beside the suites' ones" */
    it("lists the suite's first, then the plan's", async () => {
      const suiteCopy = { ...attachment("evaluator-2"), id: "suite-attachment" };
      testSuites = [archivedTestSuite([suiteCopy])];
      const { suiteId: planId } = await runPlan([attachment("evaluator-1")]);

      await expect(
        service.getRunAttachments({ projectId, suiteId: "suite-1", planId }),
      ).resolves.toEqual([suiteCopy, attachment("evaluator-1")]);
    });
  });

  describe("when the suite and the plan attach the same evaluator", () => {
    /** @scenario "A run's evaluators are its test suite's, then its plan's own, each listed once" */
    it("keeps the suite's copy only", async () => {
      const suiteCopy = { ...attachment("evaluator-1"), id: "suite-attachment" };
      testSuites = [archivedTestSuite([suiteCopy])];
      const { suiteId: planId } = await runPlan([attachment("evaluator-1")]);

      await expect(
        service.getRunAttachments({ projectId, suiteId: "suite-1", planId }),
      ).resolves.toEqual([suiteCopy]);
    });
  });

  describe("when the run names neither a suite nor a plan", () => {
    it("carries no evaluators", async () => {
      await expect(
        service.getRunAttachments({ projectId, suiteId: null, planId: null }),
      ).resolves.toEqual([]);
    });
  });
});

describe("the saved evaluators a run's attachments name", () => {
  describe("when one attachment names an evaluator the project no longer holds", () => {
    it("answers the ones it holds, by id, and leaves the other out", async () => {
      const evaluators = await service.getAttachedEvaluators({
        projectId,
        attachments: [attachment("evaluator-1"), attachment("evaluator-gone")],
      });

      expect([...evaluators.keys()]).toEqual(["evaluator-1"]);
      expect(evaluators.get("evaluator-1")?.fields).toEqual([
        { identifier: "output", type: "str" },
      ]);
    });
  });
});

describe("a run of a test suite whose scenarios are filed under it", () => {
  const live = (evaluators: EvaluatorAttachment[]): ScenarioTestSuite => ({
    ...archivedTestSuite(evaluators),
    archivedAt: null,
  });

  /** @scenario "A run is refused while a suite evaluator has a missing required mapping" */
  it("is refused when the suite's evaluator has a required input unmapped", async () => {
    testSuites = [live([{ ...attachment("evaluator-1"), mappings: {} }])];
    filed = [filedScenario("suite-1")];

    await expect(runPlan([])).rejects.toMatchObject({
      code: "suite_evaluator_mappings_missing",
      meta: { evaluatorId: "evaluator-1", suiteId: "suite-1", inputs: ["output"] },
    });
    expect(database.plans.size).toBe(0);
  });

  /** @scenario "A run plan is refused at the start when a moved check misses a required field" */
  it("is refused when a moved check's required field is unmapped, naming it", async () => {
    movedFields = [
      { identifier: "output", type: "str" },
      { identifier: "expected_output", type: "str" },
      { identifier: "input", type: "str", optional: true },
    ];
    testSuites = [live([attachment("evaluator-1")])];
    filed = [filedScenario("suite-1")];

    await expect(runPlan([])).rejects.toMatchObject({
      code: "suite_evaluator_mappings_missing",
      meta: { evaluatorId: "evaluator-1", inputs: ["expected_output"] },
    });
  });

  /** @scenario "A duplicated plan attachment with a missing mapping does not refuse a run the suite's own attachment fully maps" */
  it("is not refused by a plan's copy of an evaluator the suite maps fully", async () => {
    testSuites = [live([attachment("evaluator-1")])];
    filed = [filedScenario("suite-1")];

    await expect(runPlan([{ ...attachment("evaluator-1"), mappings: {} }])).resolves.toBeDefined();
  });
});

describe("a run plan carrying its own copy of an evaluator its test suite attaches", () => {
  const live = (evaluators: EvaluatorAttachment[]): ScenarioTestSuite => ({
    ...archivedTestSuite(evaluators),
    archivedAt: null,
  });
  const toolOutput: EvaluatorAttachment = {
    ...attachment("evaluator-1"),
    id: "plan-attachment-1",
    mappings: {
      output: {
        type: "source",
        sourceId: "trace",
        path: ["tool_calls", "lookup_capital", "output"],
      },
    },
  };

  describe("when the plan's copy maps an input differently", () => {
    /** @scenario "A plan copy of a suite evaluator mapped differently is reported as shadowed" */
    it("runs and names the evaluator and the suite whose mapping runs", async () => {
      testSuites = [live([attachment("evaluator-1")])];
      filed = [filedScenario("suite-1")];

      const result = await runPlan([toolOutput]);

      expect(result.shadowedEvaluators).toEqual([
        { evaluatorId: "evaluator-1", suiteId: "suite-1" },
      ]);
    });
  });

  describe("when the plan carries two copies that both differ from the suite's", () => {
    /** @scenario "A plan copy of a suite evaluator mapped differently is reported as shadowed" */
    it("names the evaluator once for the suite", async () => {
      testSuites = [live([attachment("evaluator-1")])];
      filed = [filedScenario("suite-1")];

      const result = await runPlan([toolOutput, { ...toolOutput, id: "plan-attachment-2" }]);

      expect(result.shadowedEvaluators).toEqual([
        { evaluatorId: "evaluator-1", suiteId: "suite-1" },
      ]);
    });
  });

  describe("when the plan's copy maps every input the same way", () => {
    /** @scenario "A plan copy of a suite evaluator mapped the same way is not reported" */
    it("names no shadowed evaluator", async () => {
      testSuites = [live([attachment("evaluator-1")])];
      filed = [filedScenario("suite-1")];

      const result = await runPlan([{ ...attachment("evaluator-1"), id: "plan-attachment-1" }]);

      expect(result.shadowedEvaluators).toEqual([]);
    });
  });

  describe("when the suite holds the evaluator twice and the plan copy matches the second", () => {
    /** @scenario "A plan copy is compared with the suite attachment that runs when the suite holds the evaluator twice" */
    it("names the evaluator, because the suite's first attachment is the one that runs", async () => {
      testSuites = [
        live([attachment("evaluator-1"), { ...toolOutput, id: "attachment-evaluator-1-second" }]),
      ];
      filed = [filedScenario("suite-1")];

      const result = await runPlan([toolOutput]);

      expect(result.shadowedEvaluators).toEqual([
        { evaluatorId: "evaluator-1", suiteId: "suite-1" },
      ]);
    });
  });
});
