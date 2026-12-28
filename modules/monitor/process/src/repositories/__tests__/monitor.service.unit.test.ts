/**
 * @vitest-environment node
 * The monitor service over the memory repository: the rules a write is subject
 * to, with no door and no database in the way.
 * @see specs/monitor-service.feature
 */
import { EvaluatorNotFoundError, evaluatorSchema } from "@langwatch/evaluator-contract";
import {
  MonitorEvaluatorRequiredError,
  MonitorNotFoundError,
  MonitorParametersUnusedError,
  monitorApiCreateInputSchema,
  type MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import { describe, expect, it } from "vitest";
import { ZodError } from "zod";

import { FakeMonitorEvaluators, FakeRecoverySwitch } from "../../app/__tests__/monitor.fixture.ts";
import { MonitorService } from "../../services/monitor.service.ts";
import { MemoryMonitorRepository } from "../memory/memory.monitor.repository.ts";

const NOW = new Date("2026-08-24T00:00:00.000Z");
const noPeople = { getProfiles: async () => [] };

const stored: MonitorWithEvaluator = {
  id: "monitor_1",
  projectId: "project_1",
  experimentId: null,
  evaluatorId: "evaluator_1",
  checkType: "hallucination",
  name: "Hallucination",
  slug: "hallucination-1",
  executionMode: "ON_MESSAGE",
  enabled: true,
  preconditions: [],
  parameters: {},
  mappings: { mapping: {}, expansions: [] },
  sample: 1,
  level: "trace",
  threadIdleTimeout: null,
  createdAt: NOW,
  updatedAt: NOW,
  evaluator: null,
};

function harness(
  options: { seed?: readonly MonitorWithEvaluator[]; known?: readonly string[]; id?: string } = {},
) {
  const repository = MemoryMonitorRepository.create({ seed: options.seed ?? [] });
  const evaluators = new FakeMonitorEvaluators(options.known ?? ["evaluator_1"]);

  return {
    repository,
    evaluators,
    service: MonitorService.create({
      repository,
      evaluators,
      featureFlags: new FakeRecoverySwitch(),
      users: noPeople,
      privacy: {
        getPiiEvaluationAccess: async () => ({ kind: "available" }),
        getPiiCheckTerms: async () => ({
          terms: { kind: "charged", by: "checks_price", since: 0 },
          monthlyMaximumNanoUsd: null,
          usedNanoUsd: 0,
          pausedUntil: null,
        }),
      },
      generateId: () => options.id ?? "monitor_test",
    }),
  };
}

const create = {
  projectId: "project_1",
  name: "Monitor",
  checkType: "hallucination",
  preconditions: [],
  parameters: {},
  mappings: {},
  sample: 1,
  executionMode: "ON_MESSAGE" as const,
};

/** The public create input, which carries no id. */
const wireCreate = {
  projectId: "project_1",
  name: "Monitor",
  checkType: "hallucination",
  preconditions: [],
  settings: {},
  sample: 1,
  executionMode: "ON_MESSAGE" as const,
};

const update = {
  id: "monitor_1",
  projectId: "project_1",
  name: "Monitor",
  checkType: "hallucination",
  preconditions: [],
  parameters: {},
  mappings: {},
  sample: 1,
  executionMode: "ON_MESSAGE" as const,
};

describe("MonitorService", () => {
  /** @scenario "Creating a monitor requires a project evaluator" */
  it("requires an evaluator on create", async () => {
    const { service } = harness();

    await expect(service.create(create)).rejects.toBeInstanceOf(MonitorEvaluatorRequiredError);
  });

  /** @scenario "A module caller creates a monitor under the id it gives" */
  it("creates under the id the caller gives, and mints one otherwise", async () => {
    const { service } = harness({ id: "monitor_minted" });

    const reserved = await service.create({
      ...create,
      id: "monitor_reserved",
      evaluatorId: "evaluator_1",
    });
    const minted = await service.create({ ...create, evaluatorId: "evaluator_1" });

    expect(reserved.id).toBe("monitor_reserved");
    expect(minted.id).toBe("monitor_minted");
    expect(monitorApiCreateInputSchema.parse({ ...wireCreate, id: "x" })).not.toHaveProperty("id");
  });

  /** @scenario "Updating a legacy monitor may preserve its missing evaluator" */
  /** @scenario "Monitor mappings are canonicalised" */
  it("preserves an omitted evaluator and normalises mappings on update", async () => {
    const { service } = harness({ seed: [stored], known: [] });

    const updated = await service.update(update);

    expect(updated.mappings).toEqual({ mapping: {}, expansions: [] });
    expect(updated.evaluatorId).toBe("evaluator_1");
  });

  describe("when the settings-recovery switch cannot be read", () => {
    it("keeps recovery active and refuses parameters the runner would not read", async () => {
      const recoverySwitch = new FakeRecoverySwitch();
      recoverySwitch.unreadable = true;
      const service = MonitorService.create({
        repository: MemoryMonitorRepository.create(),
        evaluators: new FakeMonitorEvaluators(["evaluator_1"], {
          evaluator_1: { evaluatorType: "langevals/llm_boolean", prompt: "Polite?" },
        }),
        featureFlags: recoverySwitch,
        users: noPeople,
        privacy: {
          getPiiEvaluationAccess: async () => ({ kind: "available" }),
          getPiiCheckTerms: async () => ({
            terms: { kind: "charged", by: "checks_price", since: 0 },
            monthlyMaximumNanoUsd: null,
            usedNanoUsd: 0,
            pausedUntil: null,
          }),
        },
        generateId: () => "monitor_test",
      });

      await expect(
        service.create({ ...create, evaluatorId: "evaluator_1", parameters: { prompt: "Rude?" } }),
      ).rejects.toBeInstanceOf(MonitorParametersUnusedError);
    });
  });

  /** @scenario "Explicitly removing an evaluator is rejected" */
  it("rejects explicitly removing an evaluator", async () => {
    const { service } = harness({ seed: [stored] });

    await expect(service.update({ ...update, evaluatorId: null })).rejects.toBeInstanceOf(
      MonitorEvaluatorRequiredError,
    );
  });

  /** @scenario "Missing monitor reads throw" */
  it("throws for a missing monitor", async () => {
    const { service } = harness();

    await expect(service.getById({ id: "missing", projectId: "project_1" })).rejects.toBeInstanceOf(
      MonitorNotFoundError,
    );
  });

  /** @scenario "Runtime reads are project scoped" */
  it("reads enabled on-message monitors of one project only", async () => {
    const { service } = harness({
      seed: [stored, { ...stored, id: "monitor_2", projectId: "project_2", name: "Other" }],
    });

    await expect(
      service.listEnabledGuardrailMonitors({
        projectId: "project_1",
        evaluatorIds: ["evaluator_1"],
      }),
    ).resolves.toEqual([]);
    await expect(service.getAllForProject({ projectId: "project_2" })).resolves.toMatchObject([
      { id: "monitor_2" },
    ]);
  });

  describe("when a guardrail is pinned to a label of a workflow evaluator", () => {
    /** @scenario "a guardrail pinned to a label runs the workflow saved at that label" */
    it("carries the workflow the evaluator holds at that label", async () => {
      const latest = evaluatorSchema.parse({
        id: "evaluator_1",
        projectId: "project_1",
        name: "Quality",
        slug: "quality",
        type: "workflow",
        config: {},
        workflowId: "workflow_latest",
        copiedFromEvaluatorId: null,
        archivedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
      });
      const { service, evaluators } = harness({
        seed: [
          {
            ...stored,
            checkType: "workflow",
            executionMode: "AS_GUARDRAIL",
            evaluatorLabel: "production",
            evaluator: latest,
          },
        ],
      });
      evaluators.labelledWorkflows.evaluator_1 = { production: "workflow_at_label" };

      const guardrails = await service.listEnabledGuardrailMonitors({
        projectId: "project_1",
        evaluatorIds: ["evaluator_1"],
      });

      expect(guardrails.map((guardrail) => guardrail.workflowId)).toEqual(["workflow_at_label"]);
    });
  });

  describe("when a monitor pinned to a label is listed", () => {
    /** @scenario The project's monitor list carries a pinned monitor's evaluator at its label */
    it("carries the evaluator as saved at that label", async () => {
      const latest = evaluatorSchema.parse({
        id: "evaluator_1",
        projectId: "project_1",
        name: "Quality",
        slug: "quality",
        type: "workflow",
        config: {},
        workflowId: "workflow_latest",
        copiedFromEvaluatorId: null,
        archivedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
      });
      const { service, evaluators } = harness({
        seed: [
          { ...stored, checkType: "workflow", evaluatorLabel: "production", evaluator: latest },
          {
            ...stored,
            id: "monitor_2",
            slug: "monitor-2",
            checkType: "workflow",
            evaluator: latest,
          },
        ],
      });
      evaluators.labelledWorkflows.evaluator_1 = { production: "workflow_at_label" };

      const listed = await service.getAllForProject({ projectId: "project_1" });

      const workflowOf = (id: string) =>
        listed.find((monitor) => monitor.id === id)?.evaluator?.workflowId;
      expect(workflowOf("monitor_1")).toBe("workflow_at_label");
      expect(workflowOf("monitor_2")).toBe("workflow_latest");
    });
  });

  describe("when two monitors pinned to the same label are listed", () => {
    /** @scenario Monitors pinned to the same label share one version read */
    it("reads the evaluator at that label once", async () => {
      const evaluator = evaluatorSchema.parse({
        id: "evaluator_1",
        projectId: "project_1",
        name: "Quality",
        slug: "quality",
        type: "workflow",
        config: {},
        workflowId: "workflow_latest",
        copiedFromEvaluatorId: null,
        archivedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
      });
      const pinned = { ...stored, checkType: "workflow", evaluatorLabel: "production", evaluator };
      const { service, evaluators } = harness({
        seed: [pinned, { ...pinned, id: "monitor_2", slug: "monitor-2" }],
      });

      await service.getAllForProject({ projectId: "project_1" });

      expect(evaluators.versionReads).toEqual([["evaluator_1", "production"]]);
    });
  });

  describe("when a guardrail runs an LLM judge evaluator whose failOn is true", () => {
    /** @scenario The evaluate API and guardrails read the judge's failing answers too */
    it("carries the judge engine whose failing answers decide the verdict", async () => {
      const engine = { kind: "llm_judge", resultType: "pass_fail", failOn: ["true"] } as const;
      const judge = evaluatorSchema.parse({
        id: "evaluator_1",
        projectId: "project_1",
        name: "Rude",
        slug: "rude",
        type: "evaluator",
        config: { evaluatorType: "langevals/llm_boolean", settings: { prompt: "Rude?" } },
        engine,
        workflowId: null,
        copiedFromEvaluatorId: null,
        archivedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
      });
      const { service, evaluators } = harness({
        seed: [
          {
            ...stored,
            checkType: "langevals/llm_boolean",
            executionMode: "AS_GUARDRAIL",
            evaluator: judge,
          },
        ],
      });
      evaluators.findById = async () => judge;

      const [guardrail] = await service.listEnabledGuardrailMonitors({
        projectId: "project_1",
        evaluatorIds: ["evaluator_1"],
      });

      expect(guardrail?.verdictEngine).toEqual(engine);
    });
  });

  /** @scenario "A copied monitor is not capped" */
  it("copies a capped monitor without its capped mark", async () => {
    const { service } = harness({
      seed: [{ ...stored, dailyCapUsd: 1, cappedUntil: new Date("2026-12-14T00:00:00.000Z") }],
      id: "monitor_replica",
    });

    const replica = await service.replicate({
      sourceMonitorId: "monitor_1",
      sourceProjectId: "project_1",
      targetProjectId: "project_2",
      evaluatorId: null,
    });

    expect(replica).toMatchObject({ dailyCapUsd: 1, cappedUntil: null });
  });

  /** @scenario "Replicating a monitor creates a disabled target monitor" */
  it("replicates a monitor disabled into the target project", async () => {
    const { service, repository } = harness({
      seed: [stored, { ...stored, id: "monitor_taken", projectId: "project_2" }],
      id: "monitor_replica",
    });

    const replica = await service.replicate({
      sourceMonitorId: "monitor_1",
      sourceProjectId: "project_1",
      targetProjectId: "project_2",
      evaluatorId: null,
    });

    expect(replica).toMatchObject({
      id: "monitor_replica",
      projectId: "project_2",
      evaluatorId: null,
      enabled: false,
      experimentId: null,
      name: "Hallucination (2)",
      slug: "hallucination-2-plica",
    });
    await expect(
      repository.findById({ id: "monitor_1", projectId: "project_1" }),
    ).resolves.toMatchObject({ name: "Hallucination", enabled: true });
  });

  describe("given an experiment being published as a monitor", () => {
    const published = {
      projectId: "project_1",
      experimentId: "experiment_1",
      name: "Answer relevancy",
      checkType: "ragas/answer_relevancy",
      slug: "answer-relevancy",
      preconditions: [{ field: "input", rule: "contains", value: "hello" }],
      parameters: { model: "gpt-5-mini" },
      mappings: { mapping: {}, expansions: [] },
      sample: 0.5,
      enabled: true,
      executionMode: "ON_MESSAGE",
    };

    describe("when the wizard saves it", () => {
      it("stores it against the experiment it is published for", async () => {
        const { service, repository } = harness();

        const written = await service.upsertForExperiment(published);

        expect(written).toMatchObject({
          projectId: "project_1",
          experimentId: "experiment_1",
          slug: "answer-relevancy",
          id: "monitor_test",
        });
        await expect(repository.findAll({ projectId: "project_1" })).resolves.toHaveLength(1);
      });

      it("stores the preconditions and parameters as the wizard left them", async () => {
        const { service } = harness();

        const written = await service.upsertForExperiment(published);

        expect(written.preconditions).toEqual([
          { field: "input", rule: "contains", value: "hello" },
        ]);
        expect(written.parameters).toEqual({ model: "gpt-5-mini" });
      });

      it("asks no evaluator to vouch for the check the experiment names", async () => {
        const { service, evaluators } = harness({ known: [] });

        await expect(service.upsertForExperiment(published)).resolves.toBeDefined();
        expect(evaluators.archived).toEqual([]);
      });
    });

    describe("when another evaluation in the project cannot be read", () => {
      /** @scenario "Another evaluation that cannot be read does not block an experiment" */
      it("still publishes the experiment and removes its evaluation", async () => {
        const { service, repository } = harness();
        const findAll = repository.findAll.bind(repository);
        repository.findAll = () => Promise.reject(new Error("unreadable row"));

        await expect(service.upsertForExperiment(published)).resolves.toMatchObject({
          experimentId: "experiment_1",
        });
        await service.deleteForExperiment({ projectId: "project_1", experimentId: "experiment_1" });

        await expect(findAll({ projectId: "project_1" })).resolves.toEqual([]);
      });
    });

    describe("when the experiment never configured a trace mapping", () => {
      it("canonicalises it, because the empty shape crashes the evaluator read", async () => {
        const { service } = harness();

        const written = await service.upsertForExperiment({ ...published, mappings: {} });

        expect(written.mappings).toEqual({ mapping: {}, expansions: [] });
      });
    });

    describe("when the stored execution mode is not one this platform runs", () => {
      it("refuses the save rather than writing a monitor that never fires", async () => {
        const { service, repository } = harness();

        await expect(
          service.upsertForExperiment({ ...published, executionMode: "WHENEVER" }),
        ).rejects.toThrow(ZodError);
        await expect(repository.findAll({ projectId: "project_1" })).resolves.toEqual([]);
      });
    });
  });

  // Ported from the REST family's Postgres integration test, which proved this
  // by posting an unknown evaluator id and reading back a 404. The rule is the
  // service's: a monitor may only name an evaluator its own project has.
  /** @scenario "Creating a monitor with an unknown evaluator is rejected" */
  it("refuses a create naming an evaluator the project does not have", async () => {
    const { service, repository } = harness({ known: [] });

    await expect(
      service.create({ ...create, evaluatorId: "evaluator_missing" }),
    ).rejects.toBeInstanceOf(EvaluatorNotFoundError);
    await expect(repository.findAll({ projectId: "project_1" })).resolves.toEqual([]);
  });
});
