import type { AgentApi } from "@langwatch/agent-contract";
import type { DatasetApi } from "@langwatch/dataset-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import {
  ExperimentNotFoundError,
  ExperimentDspyStepNotFoundError,
  createInitialState,
  type ExperimentDspyStep,
  type Experiment,
  type ExperimentRun,
  type SaveExperimentInput,
  type PersistedEvaluationsV3State,
  persistedEvaluationsV3StateSchema,
} from "@langwatch/experiment-contract";
import type { PromptApi } from "@langwatch/prompt-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal, type Instant } from "@langwatch/time";
import type { TraceApi } from "@langwatch/trace-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";
import { describe, expect, it, vi } from "vitest";

import { ExperimentExecution } from "../../features/run/services/experiment-run-command-dispatcher.service.ts";
import { NoopExperimentWorkbenchUpdates } from "../../features/workbench/services/experiment-workbench.service.ts";
import { ExperimentCarriedBoardService } from "../../services/experiment-carried-board.service.ts";
import { ExperimentResultDispatchService } from "../../services/experiment-result-dispatch.service.ts";
import { ExperimentService } from "../../services/experiment.service.ts";
import type { ExperimentDspyRetentionRepository } from "../experiment-dspy-retention.repository.ts";
import { ExperimentDspyRepository } from "../experiment-dspy.repository.ts";
import { ExperimentRunRepository } from "../experiment-run.repository.ts";
import type { ExperimentRepository, ExperimentRowState } from "../experiment.repository.ts";

const prompts = {} as PromptApi;
prompts.getAllPrompts = async () => [];
const agents = createApiFixture<AgentApi>({ exists: async () => false });
const evaluators: EvaluatorApi = createApiFixture<EvaluatorApi>();
evaluators.getById = async () => {
  throw new Error("missing");
};
const workflows: WorkflowApi = createApiFixture<WorkflowApi>();
workflows.getById = async () => {
  throw new Error("missing");
};
const dataset = {} as DatasetApi;
dataset.getByIds = async () => [];
const references = { prompts, agents, evaluators, workflows, dataset };

const row = (overrides: Partial<Experiment> = {}): Experiment => ({
  id: "experiment_1",
  name: "Draft",
  type: "EVALUATIONS_V3",
  slug: "draft",
  projectId: "project_1",
  workflowId: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  archivedAt: null,
  workbenchState: null,
  workbenchVersion: 0,
  ...overrides,
});

class MemoryExperimentRepository implements ExperimentRepository {
  values: Experiment[] = [];
  states = new Map<string, ExperimentRowState>();
  workbenches = new Map<
    string,
    {
      experimentId: string;
      slug: string;
      name: string | null;
      state: PersistedEvaluationsV3State | null;
      version: number;
      updatedAt: Date;
      actorLabel?: "user" | "langy" | "api";
      runId?: string;
      versions: { version: number; autoSaved: boolean; state: unknown; runId?: string }[];
    }
  >();

  async findById(input: { id: string; projectId: string }) {
    return (
      this.values.find((value) => value.id === input.id && value.projectId === input.projectId) ??
      null
    );
  }
  async findBySlug(input: { slug: string; projectId: string; type?: Experiment["type"] }) {
    return (
      this.values.find(
        (value) =>
          value.slug === input.slug &&
          value.projectId === input.projectId &&
          (!input.type || value.type === input.type),
      ) ?? null
    );
  }
  async findAll(input: { projectId: string }) {
    return this.values.filter((value) => value.projectId === input.projectId);
  }
  async findPage(input: { projectId: string; skip: number; take: number }) {
    return (await this.findAll(input)).slice(input.skip, input.skip + input.take);
  }
  async listEvaluationsListPage() {
    return { experiments: [], totalHits: 0 };
  }
  async count(input: { projectId: string }) {
    return (await this.findAll(input)).length;
  }
  countUsage(): never {
    throw new Error("unused");
  }
  findKinds(): never {
    throw new Error("unused");
  }
  async findLatest(input: { projectId: string }) {
    return (await this.findAll(input)).at(-1) ?? null;
  }
  async findForWorkflow(input: { projectId: string; workflowId: string }) {
    return (
      this.values.find(
        (value) => value.projectId === input.projectId && value.workflowId === input.workflowId,
      ) ?? null
    );
  }
  async findIdBySlug(input: { projectId: string; slug: string }) {
    const value = await this.findBySlug(input);
    return value ? { id: value.id, slug: value.slug } : null;
  }
  findBySlugOrId(
    _input: Parameters<ExperimentRepository["findBySlugOrId"]>[0],
  ): ReturnType<ExperimentRepository["findBySlugOrId"]> {
    throw new Error("Experiment lookup is not configured for this test repository");
  }
  async touch() {}
  async findRowState(input: { projectId: string; id: string }) {
    return this.states.get(`${input.projectId}:${input.id}`) ?? null;
  }
  async findSlugsByPrefix(input: { projectId: string; slugPrefix: string }) {
    return this.values
      .filter(
        (value) => value.projectId === input.projectId && value.slug.startsWith(input.slugPrefix),
      )
      .map((value) => value.slug);
  }
  async findDraftNames(input: { projectId: string }) {
    return (await this.findAll(input)).map((value) => ({ name: value.name }));
  }
  async findAllSlugs(input: { projectId: string }) {
    return (await this.findAll(input)).map((value) => value.slug);
  }
  async saveActive(input: SaveExperimentInput & { slug: string }) {
    const value = row({ ...input, slug: input.slug });
    this.values = this.values.filter((item) => item.id !== value.id);
    this.values.push(value);
    this.states.set(`${value.projectId}:${value.id}`, {
      slug: value.slug,
      workflowId: value.workflowId,
      archived: false,
    });
    return value;
  }
  async updateWorkbenchState(input: {
    projectId: string;
    id: string;
    workbenchState: SaveExperimentInput["workbenchState"];
  }) {
    const value = await this.findById(input);
    if (!value) return { version: 0 };
    value.workbenchState = input.workbenchState;
    value.workbenchVersion += 1;
    return { version: value.workbenchVersion };
  }
  async archiveActive(input: {
    projectId: string;
    id: string;
    archivedSlug: string;
    archivedAt: Instant;
  }) {
    const state = await this.findRowState(input);
    if (!state || state.archived) return false;
    this.states.set(`${input.projectId}:${input.id}`, {
      ...state,
      slug: input.archivedSlug,
      archived: true,
    });
    return true;
  }
  findWorkbenchState(
    input: Parameters<ExperimentRepository["findWorkbenchState"]>[0],
  ): ReturnType<ExperimentRepository["findWorkbenchState"]> {
    const workbench = [...this.workbenches.values()].find(
      (candidate) => candidate.experimentId === input.id || candidate.slug === input.slug,
    );
    if (
      !workbench ||
      !this.values.some(
        (value) => value.id === workbench.experimentId && value.projectId === input.projectId,
      )
    ) {
      throw new ExperimentNotFoundError(input.id ?? input.slug ?? "unknown");
    }
    return Promise.resolve({ ...workbench });
  }
  resolveWorkbenchSaveTarget(
    input: Parameters<ExperimentRepository["resolveWorkbenchSaveTarget"]>[0],
  ): ReturnType<ExperimentRepository["resolveWorkbenchSaveTarget"]> {
    const current = [...this.workbenches.values()].find(
      (candidate) => candidate.experimentId === input.id || candidate.slug === input.slug,
    );
    return Promise.resolve(
      current
        ? { kind: "update", state: { ...current } }
        : { kind: "create", ...(input.id ? { id: input.id } : {}) },
    );
  }
  writeWorkbenchState(
    input: Parameters<ExperimentRepository["writeWorkbenchState"]>[0],
  ): ReturnType<ExperimentRepository["writeWorkbenchState"]> {
    const workbench = this.workbenches.get(input.id);
    if (!workbench) throw new ExperimentNotFoundError(input.id);
    if (input.expectedVersion !== undefined && input.expectedVersion !== workbench.version) {
      return Promise.resolve({
        kind: "stale",
        currentVersion: workbench.version,
        actorLabel: workbench.actorLabel,
        ...(workbench.runId ? { runId: workbench.runId } : {}),
      });
    }
    workbench.version += 1;
    workbench.name = input.name;
    workbench.state = persistedEvaluationsV3StateSchema.parse(input.state);
    workbench.actorLabel = input.actor.label;
    workbench.runId = input.actor.runId;
    workbench.versions.push({
      version: workbench.version,
      autoSaved: !input.commitMessage,
      state: input.snapshot,
      ...(input.actor.runId ? { runId: input.actor.runId } : {}),
    });
    return Promise.resolve({
      kind: "saved",
      experimentId: input.id,
      slug: workbench.slug,
      version: workbench.version,
    });
  }
  createWorkbenchState(
    input: Parameters<ExperimentRepository["createWorkbenchState"]>[0],
  ): ReturnType<ExperimentRepository["createWorkbenchState"]> {
    this.values.push(
      row({ id: input.id, projectId: input.projectId, slug: input.slug, name: input.name }),
    );
    this.workbenches.set(input.id, {
      experimentId: input.id,
      slug: input.slug,
      name: input.name,
      state: persistedEvaluationsV3StateSchema.parse(input.state),
      version: 1,
      updatedAt: new Date(),
      actorLabel: input.actor.label,
      ...(input.actor.runId ? { runId: input.actor.runId } : {}),
      versions: [{ version: 1, autoSaved: !input.commitMessage, state: input.snapshot }],
    });
    return Promise.resolve({ id: input.id, slug: input.slug });
  }
  findWorkbenchVersions(
    input: Parameters<ExperimentRepository["findWorkbenchVersions"]>[0],
  ): ReturnType<ExperimentRepository["findWorkbenchVersions"]> {
    const workbench = this.workbenches.get(input.experimentId);
    return Promise.resolve(
      (workbench?.versions ?? [])
        .map((version) => ({
          counterVersion: version.version,
          version: version.version,
          autoSaved: version.autoSaved,
          commitMessage: null,
          authorId: null,
          authorLabel: "user",
          createdAt: new Date(),
          updatedAt: new Date(),
        }))
        .reverse()
        .slice(0, input.take),
    );
  }
  hasWorkbenchVersionOfRun(
    input: Parameters<ExperimentRepository["hasWorkbenchVersionOfRun"]>[0],
  ): ReturnType<ExperimentRepository["hasWorkbenchVersionOfRun"]> {
    const versions = this.workbenches.get(input.experimentId)?.versions ?? [];
    return Promise.resolve(versions.some((version) => version.runId === input.runId));
  }
  findWorkbenchVersion(
    input: Parameters<ExperimentRepository["findWorkbenchVersion"]>[0],
  ): ReturnType<ExperimentRepository["findWorkbenchVersion"]> {
    const found = this.workbenches
      .get(input.experimentId)
      ?.versions.find((version) => version.version === input.version);
    if (!found) throw new Error("missing version");
    return Promise.resolve(found);
  }
}

class MemoryExperimentRunRepository extends ExperimentRunRepository {
  values: Record<string, ExperimentRun[]> = {};
  async findCellsOfTraces() {
    return [];
  }
  async eraseVerdicts() {}
  async eraseTraces() {}
  async settleStateDeletes() {}
  async findCellOfTrace() {
    return null;
  }
  async findStoredCells() {
    return [];
  }
  async findAll() {
    return this.values;
  }
  async findAggregates() {
    return {};
  }
  async findSummaries() {
    return {};
  }
  async listPage(input: { experimentId: string }) {
    const runs = this.values[input.experimentId] ?? [];
    return { runs, totalHits: runs.length };
  }
  async findRun() {
    return null;
  }
  async findWorkflowVersions() {
    return {};
  }
}

class MemoryExperimentExecution extends ExperimentExecution {
  startExperimentRun = vi.fn(async () => {});
  recordTargetResult = vi.fn(async () => {});
  recordEvaluatorResult = vi.fn(async () => {});
  completeExperimentRun = vi.fn(async () => {});
}

class MemoryExperimentDspyRepository extends ExperimentDspyRepository {
  values: ExperimentDspyStep[] = [];

  async upsert({ step: input }: { step: ExperimentDspyStep }): Promise<void> {
    this.values = this.values.filter(
      (value) =>
        !(
          value.tenantId === input.tenantId &&
          value.experimentId === input.experimentId &&
          value.runId === input.runId &&
          value.stepIndex === input.stepIndex
        ),
    );
    this.values.push(input);
  }

  async findAll(input: { tenantId: string; experimentId: string }) {
    return this.values
      .filter(
        (value) => value.tenantId === input.tenantId && value.experimentId === input.experimentId,
      )
      .map((value) => ({
        tenantId: value.tenantId,
        experimentId: value.experimentId,
        runId: value.runId,
        stepIndex: value.stepIndex,
        workflowVersionId: value.workflowVersionId,
        score: value.score,
        label: value.label,
        optimizerName: value.optimizerName,
        llmCallsTotal: value.llmCalls.length,
        llmCallsTotalTokens: 0,
        llmCallsTotalCost: 0,
        createdAt: value.createdAt,
      }));
  }

  async findStep(input: {
    tenantId: string;
    experimentId: string;
    runId: string;
    stepIndex: string;
  }) {
    return (
      this.values.find(
        (value) =>
          value.tenantId === input.tenantId &&
          value.experimentId === input.experimentId &&
          value.runId === input.runId &&
          value.stepIndex === input.stepIndex,
      ) ?? null
    );
  }
}

const build = (
  repository = new MemoryExperimentRepository(),
  execution = new MemoryExperimentExecution(),
) => {
  const runRepository = new MemoryExperimentRunRepository();
  const dspyRepository = new MemoryExperimentDspyRepository();
  return {
    repository,
    runRepository,
    dspyRepository,
    execution,
    service: ExperimentService.create({
      repository,
      runRepository,
      dspyRepository,
      dspyRetention: createApiFixture<ExperimentDspyRetentionRepository>(),
      execution,
      slugify: (value) => value.toLowerCase().replaceAll(" ", "-"),
      newId: () => "generated",
      now: () => Temporal.Instant.fromEpochMilliseconds(1),
      references,
      traces: createApiFixture<TraceApi>(),
      updates: NoopExperimentWorkbenchUpdates.create(),
    }),
  };
};

describe("ExperimentService", () => {
  const workbenchState = (name = "Workbench"): PersistedEvaluationsV3State => ({
    name,
    datasets: [
      {
        id: "dataset_1",
        name: "Inline",
        type: "inline",
        columns: [{ id: "input", name: "input", type: "string" }],
      },
    ],
    activeDatasetId: "dataset_1",
    targets: [],
    evaluators: [],
  });
  const dspyStep: ExperimentDspyStep = {
    tenantId: "project_1",
    experimentId: "experiment_1",
    runId: "run_1",
    stepIndex: "0",
    score: 0.5,
    label: "score",
    optimizerName: "MIPROv2",
    optimizerParameters: {},
    predictors: [],
    examples: [],
    llmCalls: [],
    createdAt: 1,
    insertedAt: 1,
    updatedAt: 1,
  };

  it("refuses malformed workbench state before it can create a row", async () => {
    const { service, repository } = build();

    await expect(
      service.createEvaluationsV3({
        projectId: "project_1",
        state: { name: "Broken" },
        actor: { label: "user" },
      }),
    ).rejects.toMatchObject({ code: "experiment_invalid_workbench_state" });
    expect(repository.values).toEqual([]);
  });

  /** @scenario "A stale save is refused with the version to read again" */
  it("enforces expectedVersion as a compare-and-set", async () => {
    const { service } = build();
    const created = await service.createEvaluationsV3({
      projectId: "project_1",
      state: workbenchState(),
      actor: { label: "user" },
    });
    await service.saveWorkbenchState({
      projectId: "project_1",
      id: created.experimentId,
      state: workbenchState("First"),
      expectedVersion: created.version,
      actor: { label: "user" },
    });

    await expect(
      service.saveWorkbenchState({
        projectId: "project_1",
        id: created.experimentId,
        state: workbenchState("Stale"),
        expectedVersion: created.version,
        actor: { label: "user" },
      }),
    ).rejects.toMatchObject({
      code: "experiment_stale_workbench_state",
      meta: { currentVersion: 2 },
    });
  });

  /** @scenario "A setup that cannot be read is refused with its code" */
  it("refuses a save whose setup does not match the schema, leaving the row as it was", async () => {
    const { service } = build();
    const created = await service.createEvaluationsV3({
      projectId: "project_1",
      state: workbenchState(),
      actor: { label: "user" },
    });

    await expect(
      service.saveWorkbenchState({
        projectId: "project_1",
        id: created.experimentId,
        state: { name: "Broken" },
        actor: { label: "user" },
      }),
    ).rejects.toMatchObject({ code: "experiment_invalid_workbench_state" });
    expect(
      (await service.getWorkbenchState({ projectId: "project_1", id: created.experimentId }))
        .version,
    ).toBe(created.version);
  });

  it("keeps run results out of the version history", async () => {
    // The stored version is a SNAPSHOT of the setup, and results belong to a
    // run rather than to the setup that produced them. Keeping them would
    // make every version carry a copy of its outputs, and restoring one would
    // resurrect a run's results alongside its configuration.
    const { repository, service } = build();
    const created = await service.createEvaluationsV3({
      projectId: "project_1",
      state: workbenchState("Original"),
      actor: { label: "user" },
    });
    const results = {
      runId: "run_1",
      targetOutputs: {},
      targetMetadata: {},
      evaluatorResults: {},
      errors: {},
    };

    await service.saveWorkbenchState({
      projectId: "project_1",
      id: created.experimentId,
      state: { ...workbenchState("Changed"), results },
      expectedVersion: created.version,
      actor: { label: "user" },
    });

    const live = await service.getWorkbenchState({
      projectId: "project_1",
      id: created.experimentId,
    });
    const stored = [...repository.workbenches.values()][0]?.versions.at(-1);
    expect(live.state?.results?.runId).toBe("run_1");
    expect((stored?.state as { results?: unknown } | undefined)?.results).toBeUndefined();
  });

  it("restores setup without discarding current run results", async () => {
    const { service } = build();
    const created = await service.createEvaluationsV3({
      projectId: "project_1",
      state: workbenchState("Original"),
      actor: { label: "user" },
    });
    await service.saveWorkbenchState({
      projectId: "project_1",
      id: created.experimentId,
      state: {
        ...workbenchState("Changed"),
        results: {
          runId: "run_1",
          targetOutputs: {},
          targetMetadata: {},
          evaluatorResults: {},
          errors: {},
        },
      },
      expectedVersion: created.version,
      actor: { label: "user" },
    });
    await service.restoreWorkbenchVersion({
      projectId: "project_1",
      id: created.experimentId,
      version: created.version,
      actor: { label: "user" },
    });

    const restored = await service.getWorkbenchState({
      projectId: "project_1",
      id: created.experimentId,
    });
    expect(restored.state?.name).toBe("Original");
    expect(restored.state?.results?.runId).toBe("run_1");
  });

  /** @scenario "An agent edits an experiment through the REST surface" */
  it("lists both saves and the restore, newest first", async () => {
    const { service } = build();
    const created = await service.createEvaluationsV3({
      projectId: "project_1",
      state: workbenchState("Original"),
      actor: { label: "api" },
    });
    await service.saveWorkbenchState({
      projectId: "project_1",
      id: created.experimentId,
      state: workbenchState("Changed"),
      expectedVersion: created.version,
      actor: { label: "api" },
    });
    await service.restoreWorkbenchVersion({
      projectId: "project_1",
      id: created.experimentId,
      version: created.version,
      actor: { label: "api" },
    });

    const page = await service.listWorkbenchVersions({
      projectId: "project_1",
      id: created.experimentId,
    });

    const versions = page.versions.map((entry) => entry.version);
    expect(versions.length).toBeGreaterThanOrEqual(3);
    expect(versions).toEqual(versions.toSorted((a, b) => b - a));
  });

  /** @scenario "DSPy steps use the Experiment service" */
  it("owns DSPy step writes and reads", async () => {
    const { service } = build();
    await service.upsertDspyStep(dspyStep);

    await expect(
      service.getDspyStep({
        tenantId: "project_1",
        experimentId: "experiment_1",
        runId: "run_1",
        stepIndex: "0",
      }),
    ).resolves.toEqual(dspyStep);
    await expect(
      service.listDspySteps({
        tenantId: "project_1",
        experimentId: "experiment_1",
      }),
    ).resolves.toHaveLength(1);
  });

  /** @scenario "DSPy steps use the Experiment service" */
  it("throws the Experiment DSPy error when a step is absent", async () => {
    await expect(
      build().service.getDspyStep({
        tenantId: "project_1",
        experimentId: "experiment_1",
        runId: "missing",
        stepIndex: "0",
      }),
    ).rejects.toBeInstanceOf(ExperimentDspyStepNotFoundError);
  });

  it("validates and delegates the four Eventing run commands unchanged", async () => {
    const { service, execution } = build();
    const start = {
      tenantId: "project_1",
      runId: "run_1",
      experimentId: "experiment_1",
      total: 1,
      targets: [{ id: "target_1", name: "Target", type: "prompt" }],
      occurredAt: 1,
    };
    const target = {
      tenantId: "project_1",
      runId: "run_1",
      experimentId: "experiment_1",
      index: 0,
      targetId: "target_1",
      entry: { input: "hello" },
      occurredAt: 2,
    };
    const evaluator = {
      tenantId: "project_1",
      runId: "run_1",
      experimentId: "experiment_1",
      index: 0,
      targetId: "target_1",
      evaluatorId: "evaluator_1",
      status: "processed" as const,
      occurredAt: 3,
    };
    const complete = {
      tenantId: "project_1",
      runId: "run_1",
      experimentId: "experiment_1",
      occurredAt: 4,
    };

    await service.startExperimentRun(start);
    await service.recordTargetResult(target);
    await service.recordEvaluatorResult(evaluator);
    await service.completeExperimentRun(complete);

    expect(execution.startExperimentRun).toHaveBeenCalledWith(start);
    expect(execution.recordTargetResult).toHaveBeenCalledWith(target);
    expect(execution.recordEvaluatorResult).toHaveBeenCalledWith(evaluator);
    expect(execution.completeExperimentRun).toHaveBeenCalledWith(complete);
  });

  describe("given a run that carries a board cell with a verdict", () => {
    describe("when the carried target result and verdict are recorded", () => {
      /** @scenario "A carried cell keeps its carried mark when it is recorded" */
      it("records both as carried over, so neither is streamed to the page", async () => {
        const { service, execution } = build();
        const board = ExperimentCarriedBoardService.create({
          commands: service,
          dispatches: ExperimentResultDispatchService.create(),
        });

        await board.recordCarriedOverBoard({
          projectId: "project_1",
          runId: "run_1",
          experimentId: "experiment_1",
          cells: [
            {
              rowIndex: 1,
              targetId: "target_1",
              output: "carried answer",
              evaluatorResults: [
                {
                  evaluatorId: "evaluator_1",
                  result: {
                    status: "error",
                    error_type: "EvaluatorError",
                    details: "Evaluator cannot be reached",
                    traceback: [],
                  },
                },
              ],
            },
          ],
          datasetRows: [{ input: "zero" }, { input: "one" }],
          state: createInitialState(),
        });

        expect(execution.recordTargetResult).toHaveBeenCalledWith(
          expect.objectContaining({ index: 1, carriedOver: true }),
        );
        expect(execution.recordEvaluatorResult).toHaveBeenCalledWith(
          expect.objectContaining({ index: 1, evaluatorId: "evaluator_1", carriedOver: true }),
        );
      });
    });
  });

  describe("given a project that holds no such experiment", () => {
    describe("when a required read asks for it", () => {
      /** @scenario "Required reads throw on absence" */
      /** @scenario "An unknown experiment reads as not found" */
      it("throws the Experiment's own not-found error instead of returning null", async () => {
        const { service } = build();

        await expect(
          service.getById({ projectId: "project_1", id: "missing" }),
        ).rejects.toBeInstanceOf(ExperimentNotFoundError);
        await expect(
          service.getBySlug({ projectId: "project_1", slug: "missing" }),
        ).rejects.toBeInstanceOf(ExperimentNotFoundError);
      });

      /** @scenario "Required reads throw on absence" */
      it("throws only for absence, and returns the row when the project holds it", async () => {
        const { repository, service } = build();
        repository.values.push(row());

        await expect(
          service.getById({ projectId: "project_1", id: "experiment_1" }),
        ).resolves.toMatchObject({ id: "experiment_1" });
      });
    });
  });

  describe("given an experiment that has already been archived", () => {
    describe("when a save is attempted against it", () => {
      /** @scenario "Archived experiments cannot be resurrected" */
      it("refuses the write and leaves the row archived", async () => {
        const { repository, service } = build();
        repository.values.push(row({ archivedAt: new Date(0) }));
        repository.states.set("project_1:experiment_1", {
          slug: "draft",
          workflowId: null,
          archived: true,
        });

        await expect(
          service.save({
            id: "experiment_1",
            projectId: "project_1",
            name: "Draft",
            type: "EVALUATIONS_V3",
            requestedSlug: "draft",
            slugMode: "preserve-existing",
            workflowId: null,
            workbenchState: null,
          }),
        ).rejects.toBeInstanceOf(ExperimentNotFoundError);
        expect(
          await repository.findRowState({ projectId: "project_1", id: "experiment_1" }),
        ).toMatchObject({ archived: true });
      });
    });
  });

  /** @scenario "Slugs remain unique inside a project" */
  it("deduplicates slugs inside a project", async () => {
    const { repository, service } = build();
    repository.values.push(row());
    const saved = await service.save({
      id: "experiment_2",
      projectId: "project_1",
      name: "Draft",
      type: "EVALUATIONS_V3",
      requestedSlug: "draft",
      slugMode: "deduplicate",
      workflowId: null,
      workbenchState: null,
    });
    expect(saved.slug).toBe("draft-2");
  });

  /** @scenario "Archive does not cross persistence boundaries" */
  it("archives only the Experiment row", async () => {
    const { repository, service } = build();
    repository.states.set("project_1:experiment_1", {
      slug: "draft",
      workflowId: "workflow_1",
      archived: false,
    });
    await expect(service.archive({ projectId: "project_1", id: "experiment_1" })).resolves.toEqual({
      success: true,
    });
    expect(
      await repository.findRowState({
        projectId: "project_1",
        id: "experiment_1",
      }),
    ).toMatchObject({ archived: true });
  });

  it("keeps slug resolution and run reads behind one Experiment capability", async () => {
    const { repository, runRepository, service } = build();
    repository.values.push(row());
    runRepository.values.experiment_1 = [
      {
        experimentId: "experiment_1",
        runId: "run_1",
        workflowVersion: null,
        timestamps: { createdAt: 1, updatedAt: 1 },
        summary: { evaluations: {} },
      },
    ];

    await expect(
      service.getRunsPageBySlug({
        projectId: "project_1",
        experimentSlug: "draft",
        page: 1,
        pageSize: 50,
      }),
    ).resolves.toMatchObject({
      experiment: { id: "experiment_1", slug: "draft" },
      totalHits: 1,
    });
  });

  it("throws for a missing slug instead of returning a nullable page", async () => {
    const { service } = build();
    await expect(
      service.getRunsPageBySlug({
        projectId: "project_1",
        experimentSlug: "missing",
        page: 1,
        pageSize: 50,
      }),
    ).rejects.toBeInstanceOf(ExperimentNotFoundError);
  });
});
