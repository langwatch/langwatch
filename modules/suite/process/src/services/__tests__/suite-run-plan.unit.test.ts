import type { AgentApi } from "@langwatch/agent-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { PromptApi } from "@langwatch/prompt-contract";
import { resolveRunParameters, type ScenarioApi } from "@langwatch/scenario-contract";
import {
  SuiteScopeEmptyError,
  SuiteTargetsRequiredError,
  type RunPlanConfigInput,
  type Suite,
} from "@langwatch/suite-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
/**
 * @vitest-environment node
 */
import { describe, expect, it, vi } from "vitest";

import type { SuiteExecution } from "../../app/suite.app.ts";
import type { SuiteRepository } from "../../repositories/suite.repository.ts";
import { SuiteService } from "../suite.service.ts";

const projectId = "project-1";

function baseSuite(overrides: Partial<Suite> = {}): Suite {
  return {
    id: "suite-1",
    projectId,
    name: "Refunds prod-agent",
    slug: "refunds-prod-agent",
    kind: "run_plan",
    description: null,
    scenarioIds: [],
    scope: { mode: "scenarios" },
    targets: [],
    repeatCount: 1,
    labels: [],
    simulatorModel: null,
    judgeModel: null,
    archivedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function buildService(overrides: {
  repository?: Partial<SuiteRepository>;
  scenarios?: Partial<ScenarioApi>;
  agents?: Partial<AgentApi>;
  execution?: SuiteExecution;
}) {
  // Spied so a refusal test can assert the plan row was never touched: a
  // refused run must resolve entirely from the config it was sent, never
  // read or write the stored row.
  const findOrCreatePlanByName = vi.fn(
    overrides.repository?.findOrCreatePlanByName ??
      (async ({ id, projectId: pid, name, scope, targets }) => ({
        suite: baseSuite({ id, projectId: pid, name, scope, targets }),
        created: true,
      })),
  );
  const repository: SuiteRepository = {
    resolveScopeMembership: async () => [],
    findPlanIdsByName: async () => [],
    findPlanEvaluators: async () => [],
    ...overrides.repository,
    findOrCreatePlanByName,
  } as SuiteRepository;

  const scenarios: ScenarioApi = {
    resolveRunParametersForScenarios: async () => undefined,
    getReferenceStates: async ({ ids }: { ids: string[] }) =>
      ids.map((id) => ({ id, archivedAt: null })),
    getRunConfigs: async ({ ids }: { ids: string[] }) =>
      ids.map((id): Awaited<ReturnType<ScenarioApi["getRunConfigs"]>>[number] => ({
        id,
        name: id,
        version: 1,
        situation: "",
        criteria: [],
        parameters: {},
      })),
    list: async () => [],
    listTestSuites: async () => [],
    ...overrides.scenarios,
  } as ScenarioApi;

  const execution: SuiteExecution =
    overrides.execution ??
    ({
      execute: async (input) => ({
        batchRunId: "batch-1",
        setId: `suiteset_${input.suiteId}`,
        jobCount: input.activeScenarioIds.length * input.activeTargets.length,
        skippedArchived: input.skippedArchived,
        items: [],
      }),
    } as SuiteExecution);

  const agents = createApiFixture<AgentApi>({
    getReferenceStates: async ({ ids }: { ids: string[] }) =>
      ids.map((id) => ({ id, archivedAt: null })),
    getNamesByIds: async ({ ids }: { ids: string[] }) => ids.map((id) => ({ id, name: id })),
    ...overrides.agents,
  });

  const service = SuiteService.create({
    featureFlags: createApiFixture<FeatureFlagApi>({}),
    repository,
    scenarios,
    agents,
    prompts: {} as PromptApi,
    evaluators: createApiFixture<EvaluatorApi>({}),
    execution,
    generateId: () => "suite-generated-1",
  });
  return { service, findOrCreatePlanByName };
}

const config: RunPlanConfigInput = {
  scope: { mode: "scenarios" },
  targets: [{ type: "http", referenceId: "agent-1" }],
  scenarioIds: ["scenario-1"],
};

describe("SuiteService.runPlan", () => {
  describe("when everything resolves", () => {
    it("writes the plan and queues the run", async () => {
      const { service } = buildService({});

      const result = await service.runPlan({
        projectId,
        organizationId: "org-1",
        name: "Refunds prod-agent",
        config,
        idempotencyKey: "idem-1",
      });

      expect(result.suiteId).toBe("suite-generated-1");
      expect(result.planName).toBe("Refunds prod-agent");
      expect(result.created).toBe(true);
      expect(result.batchRunId).toBe("batch-1");
    });
  });

  describe("when the config names no target", () => {
    /** @scenario "A run refused for naming no target creates no plan" */
    it("refuses before touching the plan row", async () => {
      const { service, findOrCreatePlanByName } = buildService({});

      await expect(
        service.runPlan({
          projectId,
          organizationId: "org-1",
          name: "Refunds prod-agent",
          config: { ...config, targets: [] },
          idempotencyKey: "idem-1",
        }),
      ).rejects.toThrow(SuiteTargetsRequiredError);
      expect(findOrCreatePlanByName).not.toHaveBeenCalled();
    });
  });

  describe("when the scope covers no scenario", () => {
    /** @scenario "A run refused for covering no scenario creates no plan" */
    it("refuses before touching the plan row", async () => {
      const { service, findOrCreatePlanByName } = buildService({});

      await expect(
        service.runPlan({
          projectId,
          organizationId: "org-1",
          name: "Refunds prod-agent",
          config: { ...config, scope: { mode: "labels", labels: ["checkout"] } },
          idempotencyKey: "idem-1",
        }),
      ).rejects.toThrow(SuiteScopeEmptyError);
      expect(findOrCreatePlanByName).not.toHaveBeenCalled();
    });
  });

  describe("when the name matches an existing plan", () => {
    it("joins it and reports it was not created", async () => {
      const { service } = buildService({
        repository: {
          findOrCreatePlanByName: async ({ projectId: pid, name, scope, targets }) => ({
            suite: baseSuite({ id: "existing-suite", projectId: pid, name, scope, targets }),
            created: false,
          }),
        },
      });

      const result = await service.runPlan({
        projectId,
        organizationId: "org-1",
        name: "Refunds prod-agent",
        config,
        idempotencyKey: "idem-1",
      });

      expect(result.suiteId).toBe("existing-suite");
      expect(result.created).toBe(false);
    });
  });

  describe("when the caller sends no name", () => {
    /** @scenario "A run started with no name is named after its scope and targets" */
    it("derives one from the scope label and the target names", async () => {
      const { service, findOrCreatePlanByName } = buildService({
        scenarios: {
          getNamesByIds: async () => [{ id: "scenario-1", name: "Refund flow" }],
        },
      });

      const result = await service.runPlan({
        projectId,
        organizationId: "org-1",
        config: { ...config, scope: { mode: "scenarios" } },
        idempotencyKey: "idem-1",
      });

      expect(result.planName).toBe("Refund flow agent-1");
      expect(findOrCreatePlanByName).toHaveBeenCalledWith(
        expect.objectContaining({ name: "Refund flow agent-1" }),
      );
    });

    describe("when the scope covers every scenario", () => {
      it("names the plan after the project's whole run", async () => {
        const { service } = buildService({
          repository: { resolveScopeMembership: async () => ["scenario-1"] },
        });

        const result = await service.runPlan({
          projectId,
          organizationId: "org-1",
          config: { ...config, scope: { mode: "all" }, scenarioIds: undefined },
          idempotencyKey: "idem-1",
        });

        expect(result.planName).toBe("All test cases agent-1");
      });
    });
  });

  describe("when the config carries a repeat count", () => {
    /** @scenario "A test suite run honours the repeat count sent with the run" */
    it("stores it on the plan and passes it to execution", async () => {
      const executeSpy = vi.fn(async (input: { repeatCount: number; suiteId: string }) => ({
        batchRunId: "batch-1",
        setId: `suiteset_${input.suiteId}`,
        jobCount: 1,
        skippedArchived: { scenarios: [], targets: [] },
        items: [],
      }));
      const { service, findOrCreatePlanByName } = buildService({
        repository: {
          findOrCreatePlanByName: async ({
            id,
            projectId: pid,
            name,
            scope,
            targets,
            config: cfg,
          }) => ({
            suite: baseSuite({
              id,
              projectId: pid,
              name,
              scope,
              targets,
              repeatCount: cfg.repeatCount ?? 1,
            }),
            created: true,
          }),
        },
        execution: createApiFixture<SuiteExecution>({ execute: executeSpy }),
      });

      await service.runPlan({
        projectId,
        organizationId: "org-1",
        name: "Refunds prod-agent",
        config: { ...config, repeatCount: 3 },
        idempotencyKey: "idem-1",
      });

      expect(findOrCreatePlanByName).toHaveBeenCalledWith(
        expect.objectContaining({ config: expect.objectContaining({ repeatCount: 3 }) }),
      );
      expect(executeSpy).toHaveBeenCalledWith(expect.objectContaining({ repeatCount: 3 }));
    });
  });
});

describe("given a scenario declaring a secret parameter", () => {
  const declaringSecret: Partial<ScenarioApi> = {
    getRunConfigs: async ({ ids }: { ids: string[] }) =>
      ids.map((id): Awaited<ReturnType<ScenarioApi["getRunConfigs"]>>[number] => ({
        id,
        name: id,
        version: 1,
        situation: "",
        criteria: [],
        parameters: [
          { name: "account_tier", defaultValue: "gold" },
          { name: "api_token", secret: true },
        ],
      })),
  };

  describe("when a target carries an override naming that secret", () => {
    /** @scenario A target override naming a secret parameter is refused */
    it("refuses against the targets field and schedules nothing", async () => {
      const executed = vi.fn();
      const { service, findOrCreatePlanByName } = buildService({
        scenarios: declaringSecret,
        execution: createApiFixture<SuiteExecution>({ execute: executed }),
      });

      await expect(
        service.runPlan({
          projectId,
          organizationId: "org-1",
          name: "Refunds prod-agent",
          config: {
            ...config,
            targets: [
              { type: "http", referenceId: "agent-1", runParameters: { api_token: "tok-live-1" } },
            ],
          },
          parameters: { api_token: "tok-live-1" },
          idempotencyKey: "idem-secret-1",
        }),
      ).rejects.toMatchObject({
        code: "validation_error",
        meta: { fieldErrors: { targets: [expect.any(String)] } },
      });

      expect(findOrCreatePlanByName).not.toHaveBeenCalled();
      expect(executed).not.toHaveBeenCalled();
    });
  });
});

describe("given two agents declaring one parameter with different defaults", () => {
  const declaringWorld: Partial<AgentApi> = {
    getReferenceStates: async ({ ids }: { ids: string[] }) =>
      ids.map((id) => ({
        id,
        archivedAt: null,
        type: "connector" as const,
        name: id,
        parameters: [{ name: "world", defaultValue: id === "agent-x" ? "x" : "y" }],
      })),
  };

  describe("when the second agent's target overrides it with the first agent's default", () => {
    /** @scenario "A suite plan keeps an override equal to another agent's default" */
    it("keeps the override on the stored and the run target", async () => {
      const executed = vi.fn(async () => ({
        batchRunId: "batch-1",
        setId: "suiteset_1",
        jobCount: 2,
        skippedArchived: { scenarios: [], targets: [] },
        items: [],
      }));
      const { service, findOrCreatePlanByName } = buildService({
        agents: declaringWorld,
        execution: createApiFixture<SuiteExecution>({ execute: executed }),
      });
      const overridden = {
        type: "connector" as const,
        referenceId: "agent-y",
        runParameters: { world: "x" },
      };

      await service.runPlan({
        projectId,
        organizationId: "org-1",
        name: "Refunds prod-agent",
        config: {
          ...config,
          targets: [{ type: "connector", referenceId: "agent-x" }, overridden],
        },
        idempotencyKey: "idem-world-1",
      });

      expect(findOrCreatePlanByName).toHaveBeenCalledWith(
        expect.objectContaining({ targets: expect.arrayContaining([overridden]) }),
      );
      expect(executed).toHaveBeenCalledWith(
        expect.objectContaining({ activeTargets: expect.arrayContaining([overridden]) }),
      );
    });
  });
});

describe("given an agent defaulting a parameter the run sets to another value", () => {
  describe("when the target overrides it back to the agent's default", () => {
    /** @scenario "A suite plan keeps an override equal to its default when the run sets another" */
    it("keeps the override, so the target runs with the agent's default", async () => {
      const executed = vi.fn(async () => ({
        batchRunId: "batch-1",
        setId: "suiteset_1",
        jobCount: 1,
        skippedArchived: { scenarios: [], targets: [] },
        items: [],
      }));
      const { service } = buildService({
        agents: {
          getReferenceStates: async ({ ids }: { ids: string[] }) =>
            ids.map((id) => ({
              id,
              archivedAt: null,
              type: "connector" as const,
              name: id,
              parameters: [{ name: "world", defaultValue: "a" }],
            })),
        },
        execution: createApiFixture<SuiteExecution>({ execute: executed }),
      });
      const overridden = {
        type: "connector" as const,
        referenceId: "agent-a",
        runParameters: { world: "a" },
      };

      await service.runPlan({
        projectId,
        organizationId: "org-1",
        name: "Refunds prod-agent",
        config: { ...config, targets: [overridden] },
        parameters: { world: "b" },
        idempotencyKey: "idem-world-2",
      });

      expect(executed).toHaveBeenCalledWith(
        expect.objectContaining({ activeTargets: [overridden], parameters: { world: "b" } }),
      );
    });
  });
});

/** An agent declaring "world" with the given declaration, as a connector target reads it. */
function agentDeclaringWorld(world: Record<string, unknown>): Partial<AgentApi> {
  return {
    getReferenceStates: async ({ ids }: { ids: string[] }) =>
      ids.map((id) => ({
        id,
        archivedAt: null,
        type: "connector" as const,
        name: id,
        parameters: [{ name: "world", ...world }],
      })),
  };
}

/** Scenarios read back with the given situation and stored declarations. */
type RunConfig = Awaited<ReturnType<ScenarioApi["getRunConfigs"]>>[number];

function scenariosDeclaring({
  situation,
  parameters,
}: {
  situation: string | ((id: string) => string);
  parameters: RunConfig["parameters"];
}): Partial<ScenarioApi> {
  return {
    getRunConfigs: async ({ ids }: { ids: string[] }) =>
      ids.map((id): RunConfig => ({
        id,
        name: id,
        version: 1,
        situation: typeof situation === "string" ? situation : situation(id),
        criteria: [],
        parameters,
      })),
  };
}

type ExecuteInput = Parameters<SuiteExecution["execute"]>[0];

/**
 * An execution that records each hand-off, and resolves "world" per scenario as the real one does.
 */
function recordingExecution() {
  const inputs: ExecuteInput[] = [];
  const execution = createApiFixture<SuiteExecution>({
    execute: async (input: ExecuteInput) => {
      inputs.push(input);
      return {
        batchRunId: "batch-1",
        setId: `suiteset_${input.suiteId}`,
        jobCount: input.activeScenarioIds.length * input.activeTargets.length,
        skippedArchived: input.skippedArchived,
        items: [],
      };
    },
  });
  const executedWorlds = () =>
    Promise.all(
      inputs.flatMap((input) =>
        input.activeTargets.map(async (target) => {
          const resolved = await resolveRunParameters({
            scenarios: input.scenarioConfigs,
            values: { ...input.parameters, ...target.runParameters },
            ...input.targetDeclarations?.get(target.referenceId),
          });
          return Object.fromEntries(
            [...resolved].map(([id, { parameters }]) => [id, parameters.world]),
          );
        }),
      ),
    );
  return { execution, inputs, executedWorlds };
}

describe("given a scenario whose situation defaults a parameter its agent defaults too", () => {
  describe("when the target overrides it with the agent's default", () => {
    /** @scenario "A suite plan reads a scenario's inline default before dropping an override" */
    it("keeps the override, since the scenario's inline default would win without it", async () => {
      const { service, findOrCreatePlanByName } = buildService({
        agents: agentDeclaringWorld({ defaultValue: "a" }),
        scenarios: scenariosDeclaring({ situation: "A { world: b } project", parameters: [] }),
      });
      const overridden = {
        type: "connector" as const,
        referenceId: "agent-a",
        runParameters: { world: "a" },
      };

      await service.runPlan({
        projectId,
        organizationId: "org-1",
        name: "Refunds prod-agent",
        config: { ...config, targets: [overridden] },
        idempotencyKey: "idem-world-3",
      });

      expect(findOrCreatePlanByName).toHaveBeenCalledWith(
        expect.objectContaining({ targets: [overridden] }),
      );
    });
  });
});

describe("given a scenario default outside its agent's options", () => {
  describe("when the target overrides it with that same default", () => {
    /** @scenario "A suite plan whose canonical target will not hold up stores nothing" */
    it("refuses the run before the plan is stored", async () => {
      const { service, findOrCreatePlanByName } = buildService({
        agents: agentDeclaringWorld({ options: ["busy"] }),
        scenarios: {
          ...scenariosDeclaring({
            situation: "",
            parameters: [{ name: "world", options: ["empty"], defaultValue: "empty" }],
          }),
          resolveRunParametersForScenarios: resolveRunParameters as never,
        },
      });

      await expect(
        service.runPlan({
          projectId,
          organizationId: "org-1",
          name: "Refunds prod-agent",
          config: {
            ...config,
            targets: [
              { type: "connector", referenceId: "agent-a", runParameters: { world: "empty" } },
            ],
          },
          idempotencyKey: "idem-world-4",
        }),
      ).rejects.toMatchObject({ code: "scenario_parameter_option_invalid" });
      expect(findOrCreatePlanByName).not.toHaveBeenCalled();
    });
  });
});

describe("given two scenarios whose situations default a parameter differently", () => {
  describe("when the target overrides it with the first scenario's default", () => {
    /** @scenario "A suite plan keeps an override one of its scenarios would not resolve alike" */
    it("keeps the override, since the second scenario would resolve another value", async () => {
      const { execution, executedWorlds } = recordingExecution();
      const { service, findOrCreatePlanByName } = buildService({
        agents: agentDeclaringWorld({ defaultValue: "c" }),
        scenarios: scenariosDeclaring({
          situation: (id) =>
            id === "scenario-1" ? "A { world: a } project" : "A { world: b } project",
          parameters: [],
        }),
        execution,
      });
      const overridden = {
        type: "connector" as const,
        referenceId: "agent-c",
        runParameters: { world: "a" },
      };

      await service.runPlan({
        projectId,
        organizationId: "org-1",
        name: "Refunds prod-agent",
        config: { ...config, scenarioIds: ["scenario-1", "scenario-2"], targets: [overridden] },
        idempotencyKey: "idem-world-5",
      });

      expect(findOrCreatePlanByName).toHaveBeenCalledWith(
        expect.objectContaining({ targets: [overridden] }),
      );
      expect(await executedWorlds()).toEqual([{ "scenario-1": "a", "scenario-2": "a" }]);
    });
  });
});

describe("given an agent defaulting a parameter no scenario declares", () => {
  describe("when the target overrides it with that same default", () => {
    /** @scenario "A suite plan drops an override every scenario resolves alike without it" */
    it("drops the override from the stored and the run target", async () => {
      const { execution, inputs, executedWorlds } = recordingExecution();
      const { service, findOrCreatePlanByName } = buildService({
        agents: agentDeclaringWorld({ defaultValue: "a" }),
        execution,
      });
      const plain = { type: "connector" as const, referenceId: "agent-a" };

      await service.runPlan({
        projectId,
        organizationId: "org-1",
        name: "Refunds prod-agent",
        config: { ...config, targets: [{ ...plain, runParameters: { world: "a" } }] },
        idempotencyKey: "idem-world-6",
      });

      expect(findOrCreatePlanByName).toHaveBeenCalledWith(
        expect.objectContaining({ targets: [plain] }),
      );
      expect(inputs.map((input) => input.activeTargets)).toEqual([[plain]]);
      expect(await executedWorlds()).toEqual([{ "scenario-1": "a" }]);
    });
  });
});

describe("given a run supplying a value for a parameter its agent defaults", () => {
  describe("when one target overrides it with the run's value and another with a third", () => {
    /** @scenario "A suite plan keeps an override equal to the run's own value" */
    it("keeps both overrides on the stored targets", async () => {
      const { service, findOrCreatePlanByName } = buildService({
        agents: agentDeclaringWorld({ defaultValue: "a" }),
      });
      const runsB = {
        type: "connector" as const,
        referenceId: "agent-a",
        runParameters: { world: "b" },
      };
      const runsC = {
        type: "connector" as const,
        referenceId: "agent-a",
        runParameters: { world: "c" },
      };

      await service.runPlan({
        projectId,
        organizationId: "org-1",
        name: "Refunds prod-agent",
        config: { ...config, targets: [runsB, runsC] },
        parameters: { world: "b" },
        idempotencyKey: "idem-world-7",
      });

      const stored = findOrCreatePlanByName.mock.calls[0]?.[0].targets;
      expect(stored).toHaveLength(2);
      expect(stored).toEqual(expect.arrayContaining([runsB, runsC]));
    });
  });
});

describe("SuiteService.runPlan, max parallel runs", () => {
  type ExecuteInput = Parameters<SuiteExecution["execute"]>[0];

  function recordingExecution(executed: ExecuteInput[]): SuiteExecution {
    return {
      execute: async (input) => {
        executed.push(input);
        return {
          batchRunId: "batch-1",
          setId: `suiteset_${input.suiteId}`,
          jobCount: 1,
          skippedArchived: input.skippedArchived,
          items: [],
        };
      },
    };
  }

  const run = { projectId, organizationId: "org-1", name: "Refunds prod-agent", config };

  /** A service whose stored plan carries the given max. */
  function planWithMax(executed: ExecuteInput[], maxParallel: number) {
    return buildService({
      execution: recordingExecution(executed),
      repository: {
        findOrCreatePlanByName: async ({ id, projectId: pid, name, scope, targets }) => ({
          suite: baseSuite({ id, projectId: pid, name, scope, targets, maxParallel }),
          created: false,
        }),
      },
    });
  }

  describe("when the run asks for a max and the plan has none", () => {
    /** @scenario "A run request's max overrides the plan's" */
    it("runs it with the request's max and writes nothing of it onto the plan", async () => {
      const executed: ExecuteInput[] = [];
      const { service, findOrCreatePlanByName } = buildService({
        execution: recordingExecution(executed),
      });

      await service.runPlan({ ...run, idempotencyKey: "idem-1", maxParallel: 1 });

      expect(executed[0]?.maxParallel).toBe(1);
      expect(findOrCreatePlanByName.mock.calls[0]?.[0].config).not.toHaveProperty("maxParallel");
    });
  });

  describe("when the run asks for a max and the plan has another", () => {
    /** @scenario "A run request's max overrides the plan's" */
    it("runs it with the request's max", async () => {
      const executed: ExecuteInput[] = [];
      const { service } = planWithMax(executed, 3);

      await service.runPlan({ ...run, idempotencyKey: "idem-1", maxParallel: 1 });

      expect(executed[0]?.maxParallel).toBe(1);
    });
  });

  describe("when neither the run nor the plan has a max", () => {
    /** @scenario "With no max, every run is queued at once" */
    it("runs everything at once", async () => {
      const executed: ExecuteInput[] = [];
      const { service } = buildService({ execution: recordingExecution(executed) });

      await service.runPlan({ ...run, idempotencyKey: "idem-1" });

      expect(executed[0]?.maxParallel).toBeUndefined();
    });
  });

  describe("when the plan has a max", () => {
    /** @scenario "With a max, only that many runs are queued" */
    it("runs with the plan's max without the run asking", async () => {
      const executed: ExecuteInput[] = [];
      const { service } = planWithMax(executed, 2);

      await service.runPlan({ ...run, idempotencyKey: "idem-1" });

      expect(executed[0]?.maxParallel).toBe(2);
    });
  });
});
