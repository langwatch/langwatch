import type { AgentOverview } from "@langwatch/agent-contract";
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { EvaluationApi, ReportEvaluationCommandData } from "@langwatch/evaluation-contract";
import type { Evaluator, EvaluatorApi } from "@langwatch/evaluator-contract";
import {
  COMPARISON_EVALUATOR_TYPE,
  type EvaluatorConfig,
  type ExperimentRunPlan,
} from "@langwatch/experiment-contract";
import type { ModelCost, ModelProviderApi } from "@langwatch/model-provider-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import {
  type StudioServerEvent,
  type WorkflowApi,
  WorkflowRunnerStartingError,
} from "@langwatch/workflow-contract";
/**
 * One cell of a pipeline-driven run: what it reads from the run's folds, and what it appends.
 * @see modules/experiment/specs/experiment-run-loop.feature
 */
import { beforeEach, describe, expect, it } from "vitest";

import type { ExperimentRunStreamMessage } from "../../../../repositories/experiment-run-event-stream.repository.ts";
import type { ExperimentRunProgressState } from "../../../../repositories/experiment-run-fold.repository.ts";
import { MemoryExperimentRunEventStreamRepository } from "../../../../repositories/memory/memory.experiment-run-event-stream.repository.ts";
import { MemoryExperimentRunFoldRepository } from "../../../../repositories/memory/memory.experiment-run-fold.repository.ts";
import { MemoryExperimentRunAbortRepository } from "../../../../repositories/memory/memory.experiment.repositories.ts";
import type { ExperimentRunCollaborators } from "../../../../rules/experiment-run-input.rules.ts";
import { foldEvaluatorsOf } from "../../../../rules/experiment-run-plan.rules.ts";
import { markFinished } from "../../../../rules/experiment-run-window.rules.ts";
import { createNoAttachmentsFixture } from "../../../../services/__tests__/experiment-attachments.fixture.ts";
import type { ExecutionDataServices } from "../../../../services/experiment-execution-data.service.ts";
import {
  type ExperimentCellRequest,
  ExperimentRunCellService,
} from "../experiment-run-cell.service.ts";
import { ExperimentRunModelCostService } from "../experiment-run-model-cost.service.ts";
import { ExperimentRunSandboxCredentialService } from "../experiment-run-sandbox-credential.service.ts";

const runKey = "experiment_1:run_1";

const target = (id: string) => ({
  id,
  type: "prompt" as const,
  inputs: [{ identifier: "input", type: "str" as const }],
  outputs: [{ identifier: "output", type: "str" as const }],
  mappings: {
    dataset_1: {
      input: {
        type: "source" as const,
        source: "dataset" as const,
        sourceId: "dataset_1",
        sourceField: "question",
      },
    },
  },
  localPromptConfig: {
    llm: { model: "openai/gpt-5-mini", temperature: 0 },
    messages: [{ role: "user" as const, content: "{{input}}" }],
    inputs: [{ identifier: "input", type: "str" as const }],
    outputs: [{ identifier: "output", type: "str" as const }],
  },
});

const exactMatch: EvaluatorConfig = {
  id: "exact",
  evaluatorType: "langevals/exact_match",
  inputs: [
    { identifier: "output", type: "str" },
    { identifier: "expected_output", type: "str" },
  ],
  mappings: {
    dataset_1: {
      target_a: {
        output: { type: "source", source: "target", sourceId: "target_a", sourceField: "output" },
        expected_output: {
          type: "source",
          source: "dataset",
          sourceId: "dataset_1",
          sourceField: "expected",
        },
      },
    },
  },
};

const judge = (variants: string[]): EvaluatorConfig => ({
  id: "judge",
  evaluatorType: COMPARISON_EVALUATOR_TYPE,
  inputs: [],
  mappings: {},
  comparison: {
    variants,
    hasGoldenAnswer: false,
    goldenField: "",
    includeMetrics: [],
    randomizeOrder: false,
  },
});

function planWith({
  evaluators = [exactMatch, judge(["target_a", "target_b"])],
  targets = [target("target_a"), target("target_b")],
}: {
  evaluators?: EvaluatorConfig[];
  targets?: ExperimentRunPlan["targets"];
} = {}): ExperimentRunPlan {
  return {
    concurrency: 2,
    origin: "workbench",
    persistResults: true,
    scope: { type: "full" },
    mappingDatasetId: "dataset_1",
    targets,
    evaluators,
    datasetColumns: [
      { id: "question", name: "question", type: "string" },
      { id: "expected", name: "expected", type: "string" },
    ],
    rows: [{ rowIndex: 0, entry: { question: "What is 2 + 2?", expected: "4" } }],
    cells: [
      { ordinal: 0, phase: 1, rowIndex: 0, targetId: "target_a", evaluatorIds: ["exact"] },
      { ordinal: 1, phase: 1, rowIndex: 0, targetId: "target_b", evaluatorIds: [] },
      { ordinal: 2, phase: 2, rowIndex: 0, targetId: "target_a", evaluatorId: "judge" },
    ],
    pinned: { prompts: [], workflows: [] },
  };
}

/** What the engine answers per node it is sent, every node it was sent, and each sandbox key. */
const engine: {
  answers: Map<string, StudioServerEvent>;
  dispatched: string[];
  sandboxKeys: unknown[];
  /** Each kind of event the engine was sent, and what it answers a whole-workflow run with. */
  eventTypes: string[];
  flow: StudioServerEvent[];
  /** Nodes (or "flow" for a whole-workflow run) the project's runner refuses while it starts. */
  starting: Set<string>;
} = {
  starting: new Set(),
  answers: new Map(),
  dispatched: [],
  sandboxKeys: [],
  eventTypes: [],
  flow: [],
};

function nodeIdOf(payload: object): string {
  return "node_id" in payload ? String(payload.node_id) : "";
}

function succeeds(nodeId: string, outputs: Record<string, unknown>, cost?: number): void {
  engine.answers.set(nodeId, {
    type: "component_state_change",
    payload: {
      component_id: nodeId,
      execution_state: { status: "success", outputs, ...(cost === undefined ? {} : { cost }) },
    },
  });
}

function fails(nodeId: string, error: string): void {
  engine.answers.set(nodeId, {
    type: "component_state_change",
    payload: { component_id: nodeId, execution_state: { status: "error", error } },
  });
}

const reported: string[] = [];
const reports: ReportEvaluationCommandData[] = [];

function compose({
  collaborating = {},
  agents = [],
  workflows,
  evaluators,
}: {
  /** The committed workflows a workflow target or workflow agent may name. */
  workflows?: ExecutionDataServices["workflows"];
  /** The saved evaluators a planned evaluator may name. */
  evaluators?: ExecutionDataServices["evaluators"];
  /** Real collaborators in place of the scripted ones. */
  collaborating?: Partial<Pick<ExperimentRunCollaborators, "cost" | "sandboxCredentials">>;
  /** The saved agents a target may name. */
  agents?: AgentOverview[];
} = {}) {
  const folds = MemoryExperimentRunFoldRepository.create();
  const abort = MemoryExperimentRunAbortRepository.create();
  const collaborators = createApiFixture<ExperimentRunCollaborators>(
    {
      ...collaborating,
      abort,
      attachments: createNoAttachmentsFixture(),
      evaluationReporting: createApiFixture<Pick<EvaluationApi, "reportEvaluation">>({
        reportEvaluation: async (data) => {
          reported.push(data.evaluatorId);
          reports.push(data);
        },
      }),
      studio: {
        postStudioEvent: async ({ event, onEvent }) => {
          engine.eventTypes.push(event.type);
          const refused = event.type === "execute_flow" ? "flow" : nodeIdOf(event.payload);
          if (engine.starting.has(refused)) throw new WorkflowRunnerStartingError();
          if (event.type === "execute_flow") {
            for (const serverEvent of engine.flow) onEvent(serverEvent);
            return;
          }
          const nodeId = "node_id" in event.payload ? String(event.payload.node_id) : "";
          engine.dispatched.push(nodeId);
          if ("workflow" in event.payload) {
            engine.sandboxKeys.push(event.payload.workflow.sandbox_api_key);
          }
          const answer = engine.answers.get(nodeId);
          if (answer) onEvent(answer);
        },
      },
    },
    "collaborators",
  );
  const stream = MemoryExperimentRunEventStreamRepository.create();
  const cells = ExperimentRunCellService.create({
    folds,
    stream,
    collaborators,
    services: createApiFixture<ExecutionDataServices>(
      {
        prompts: createApiFixture<ExecutionDataServices["prompts"]>({
          findByIdOrHandle: async () => null,
        }),
        agents: createApiFixture<ExecutionDataServices["agents"]>({
          getById: async ({ id }) => {
            const agent = agents.find((candidate) => candidate.id === id);
            if (!agent) throw new Error(`no agent ${id}`);
            return agent;
          },
        }),
        ...(workflows ? { workflows } : {}),
        ...(evaluators ? { evaluators } : {}),
      },
      "services",
    ),
    workflows: createApiFixture<WorkflowApi>({
      enrichStudioEvent: async ({ event }) => event,
      prepareStudioEvent: async ({ event }) => event,
    }),
  });

  return { folds, abort, cells, stream };
}

/** Saved evaluators by id, each read at its latest version number (null: no version rows). */
function savedEvaluators(latest: Record<string, number | null>): EvaluatorApi {
  const saved = (id: string): Evaluator => ({
    id,
    projectId: "project_alpha",
    name: `Saved ${id}`,
    slug: id,
    type: "evaluator",
    config: { evaluatorType: "langevals/exact_match", settings: {} },
    workflowId: null,
    copiedFromEvaluatorId: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    archivedAt: null,
  });
  return createApiFixture<EvaluatorApi>({
    findById: async ({ id }) => (id in latest ? saved(id) : undefined),
    atLabelOrLatest: async ({ evaluator }) => ({ ...evaluator, version: latest[evaluator.id] }),
  });
}

async function planned(folds: MemoryExperimentRunFoldRepository, plan = planWith()) {
  await folds.writePlan({
    runKey,
    state: {
      projectId: "project_alpha",
      runId: "run_1",
      experimentId: "experiment_1",
      plan,
      CreatedAt: 0,
      UpdatedAt: 0,
      LastEventOccurredAt: 0,
    },
  });
}

function progress(overrides: Partial<ExperimentRunProgressState> = {}): ExperimentRunProgressState {
  return {
    projectId: "project_alpha",
    runId: "run_1",
    experimentId: "experiment_1",
    planned: true,
    phaseOneCells: 2,
    evaluators: foldEvaluatorsOf(planWith()),
    finishedCells: markFinished({
      bitmap: markFinished({ bitmap: "", ordinal: 0 }),
      ordinal: 1,
    }),
    targetOutputs: {
      "0:target_a": { output: { output: "4" } },
      "0:target_b": { output: { output: "four" } },
    },
    traceIds: { "0:target_a": "trace_a" },
    evaluatorScores: {},
    experimentSlug: "experiment-one",
    status: "running",
    progress: 2,
    total: 3,
    startedAt: 0,
    recentEvents: [],
    seq: 0,
    failed: 0,
    persistResults: false,
    resultFrames: {},
    CreatedAt: 0,
    UpdatedAt: 0,
    LastEventOccurredAt: 0,
    ...overrides,
  };
}

const request = (ordinal: number, phase: 1 | 2): ExperimentCellRequest => ({
  projectId: "project_alpha",
  runId: "run_1",
  experimentId: "experiment_1",
  ordinal,
  phase,
});

beforeEach(() => {
  engine.starting.clear();
  engine.answers.clear();
  engine.dispatched = [];
  engine.sandboxKeys = [];
  engine.eventTypes = [];
  engine.flow = [];
  reported.length = 0;
  reports.length = 0;
});

describe("ExperimentRunCellService", () => {
  describe("given a target cell", () => {
    describe("when the engine answers its target and its evaluator", () => {
      /** @scenario "A cell reads its row, target and evaluators from the run's plan fold" */
      it("runs the planned target, then its evaluator, and appends both results", async () => {
        const { folds, cells } = compose();
        await planned(folds);
        succeeds("target_a", { output: "4" });
        succeeds("target_a.exact", { passed: true, score: 1 });

        const executed = await cells.execute(request(0, 1));

        expect(executed.outcome).toBe("succeeded");
        expect(engine.dispatched).toEqual(["target_a", "target_a.exact"]);
        expect(executed.results.map((result) => result.kind)).toEqual(["target", "evaluator"]);
        expect(executed.results[0]?.data).toMatchObject({
          tenantId: "project_alpha",
          runId: "run_1",
          index: 0,
          targetId: "target_a",
          entry: { question: "What is 2 + 2?", expected: "4" },
          predicted: { output: "4" },
        });
        expect(executed.results[1]?.data).toMatchObject({
          evaluatorId: "exact",
          status: "processed",
          passed: true,
        });
        expect(reported).toEqual(["exact"]);
      });
    });

    describe("when it starts after the run's fold has numbered its frames", () => {
      /** @scenario "A cell's start is published on the run's channel with the last folded seq" */
      it("publishes cell_started on the run's channel with the last folded seq, appending nothing for it", async () => {
        const { folds, cells, stream } = compose();
        await planned(folds);
        await folds.writeProgress({ state: progress({ seq: 7 }) });
        succeeds("target_a", { output: "4" });
        succeeds("target_a.exact", { passed: true, score: 1 });
        const heard: ExperimentRunStreamMessage[] = [];
        await stream.subscribe({ runId: "run_1", onMessage: (message) => heard.push(message) });

        const executed = await cells.execute(request(0, 1));

        expect(heard).toEqual([
          { seq: 7, frame: { type: "cell_started", rowIndex: 0, targetId: "target_a" } },
        ]);
        expect(executed.results.map((result) => result.kind)).toEqual(["target", "evaluator"]);
      });
    });

    describe("when its evaluator spends or fails", () => {
      /** @scenario "A verdict carries every detail its frame showed" */
      it("keeps a scored verdict's cost currency, and a failed one's error type and trace", async () => {
        const { folds, cells } = compose();
        await planned(folds);
        succeeds("target_a", { output: "4" });
        succeeds("target_a.exact", { passed: true }, 0.002);

        const scored = await cells.execute(request(0, 1));
        fails("target_a.exact", "judge crashed");
        const failed = await cells.execute(request(0, 1));

        expect(scored.results[1]?.data).toMatchObject({ cost: 0.002, costCurrency: "USD" });
        expect(failed.results[1]?.data).toMatchObject({
          evaluatorId: "exact",
          status: "error",
          errorType: "EvaluatorError",
          traceback: [],
        });
      });
    });

    describe("when its target produced a trace", () => {
      /** @scenario "A workbench verdict is reported against the trace its target produced" */
      it("reports the verdict with the target result's trace id", async () => {
        const { folds, cells } = compose();
        await planned(folds);
        engine.answers.set("target_a", {
          type: "component_state_change",
          payload: {
            component_id: "target_a",
            execution_state: { status: "success", outputs: { output: "4" }, trace_id: "trace_a" },
          },
        });
        succeeds("target_a.exact", { passed: true, score: 1 });

        const executed = await cells.execute(request(0, 1));

        expect(executed.results[0]?.data).toMatchObject({ traceId: "trace_a" });
        expect(reports).toHaveLength(1);
        expect(reports[0]).toMatchObject({ evaluatorId: "exact", traceId: "trace_a" });
      });
    });

    describe("when its code evaluator raised an error naming order 401", () => {
      /** @scenario "An experiment files an evaluator's failure under the cause its answer names" */
      it("records and reports the code's own message with its cause", async () => {
        const { folds, cells } = compose();
        await planned(folds);
        const error = "ValueError: order 401 has no items";
        engine.answers.set("target_a", {
          type: "component_state_change",
          payload: {
            component_id: "target_a",
            execution_state: { status: "success", outputs: { output: "4" }, trace_id: "trace_a" },
          },
        });
        succeeds("target_a.exact", {
          status: "error",
          details: error,
          hint: "The evaluator returned an error.",
        });

        const executed = await cells.execute(request(0, 1));

        expect(executed.results[1]?.data).toMatchObject({
          details: error,
          reason: "evaluator_error",
        });
        expect(reports).toEqual([expect.objectContaining({ error, reason: "evaluator_error" })]);
      });
    });

    describe("when its evaluator is a saved evaluator", () => {
      /** @scenario "A verdict from a saved evaluator records the evaluator version that judged it" */
      it("reports the verdict with the saved evaluator's latest version", async () => {
        const { folds, cells } = compose({
          evaluators: savedEvaluators({ evaluator_saved: 4 }),
        });
        await planned(
          folds,
          planWith({ evaluators: [{ ...exactMatch, dbEvaluatorId: "evaluator_saved" }] }),
        );
        succeeds("target_a", { output: "4" });
        succeeds("target_a.exact", { passed: true, score: 1 });

        await cells.execute(request(0, 1));

        expect(reports).toHaveLength(1);
        expect(reports[0]).toMatchObject({ evaluatorId: "exact", evaluatorVersion: 4 });
      });
    });

    describe("when its evaluator has no saved version", () => {
      /** @scenario "A verdict with no saved evaluator version records no version" */
      it("reports an inline evaluator's and an unversioned saved evaluator's verdicts with none", async () => {
        const inline = compose();
        await planned(inline.folds);
        succeeds("target_a", { output: "4" });
        succeeds("target_a.exact", { passed: true, score: 1 });
        await inline.cells.execute(request(0, 1));

        const unversioned = compose({
          evaluators: savedEvaluators({ evaluator_legacy: null }),
        });
        await planned(
          unversioned.folds,
          planWith({ evaluators: [{ ...exactMatch, dbEvaluatorId: "evaluator_legacy" }] }),
        );
        await unversioned.cells.execute(request(0, 1));

        expect(reports.map((report) => report.evaluatorVersion)).toEqual([null, null]);
      });
    });

    describe("when its target fails", () => {
      /** @scenario "A cell whose target fails finishes failed with the target's error" */
      it("finishes failed with the target's error recorded and no evaluator run", async () => {
        const { folds, cells } = compose();
        await planned(folds);
        fails("target_a", "model refused");

        const executed = await cells.execute(request(0, 1));

        expect(executed.outcome).toBe("failed");
        expect(engine.dispatched).toEqual(["target_a"]);
        expect(executed.results).toHaveLength(1);
        expect(executed.results[0]?.data).toMatchObject({ targetId: "target_a" });
        expect(executed.results[0]?.data).toHaveProperty("error");
      });
    });

    describe("when its saved prompt was removed since the run started", () => {
      /** @scenario "A cell whose target was removed since the run started fails, not the run" */
      it("finishes failed with the input error's code and appends no result", async () => {
        const { folds, cells } = compose();
        await planned(
          folds,
          planWith({ targets: [{ ...target("target_a"), promptId: "prompt_gone" }] }),
        );

        const executed = await cells.execute(request(0, 1));

        expect(executed).toMatchObject({
          outcome: "failed",
          error: { code: "experiment_evaluation_reference_not_found" },
          results: [],
        });
        expect(engine.dispatched).toEqual([]);
      });
    });

    describe("when its run was aborted", () => {
      /** @scenario "An aborted run's cell stops without running" */
      it("finishes stopped without reading the plan or dispatching", async () => {
        const { abort, cells } = compose();
        await abort.requestAbort("run_1");

        const executed = await cells.execute(request(0, 1));

        expect(executed).toEqual({ outcome: "stopped", results: [] });
        expect(engine.dispatched).toEqual([]);
      });
    });

    describe("when the project's workflow runner is still starting", () => {
      /** @scenario "A queued experiment cell that meets a starting runner is tried again" */
      it("throws the starting error with its retry hint, so the queue runs the cell again", async () => {
        const { folds, cells } = compose();
        await planned(folds);
        engine.starting.add("target_a");

        await expect(cells.execute(request(0, 1))).rejects.toMatchObject({
          code: "workflow_runner_starting",
          retryable: true,
          retryAfterMs: 30_000,
        });
        expect(reported).toEqual([]);
      });

      it("keeps a cell whose target already ran, so a retry never runs or bills it twice", async () => {
        const { folds, cells } = compose();
        await planned(folds);
        succeeds("target_a", { output: "4" });
        engine.starting.add("target_a.exact");

        const executed = await cells.execute(request(0, 1));

        expect(engine.dispatched).toEqual(["target_a"]);
        expect(executed.results.map((result) => result.kind)).toEqual(["target", "evaluator"]);
      });
    });

    describe("when the run's plan is not folded yet", () => {
      it("throws, so the queue retries the cell", async () => {
        const { cells } = compose();

        await expect(cells.execute(request(0, 1))).rejects.toThrow("no plan folded yet");
      });
    });

    describe("when another project names the run", () => {
      it("refuses to run it", async () => {
        const { folds, cells } = compose();
        await planned(folds);

        await expect(
          cells.execute({ ...request(0, 1), projectId: "project_beta" }),
        ).rejects.toThrow("another project");
        expect(engine.dispatched).toEqual([]);
      });
    });
  });

  describe("given a comparison cell", () => {
    describe("when every variant produced an output", () => {
      /** @scenario "A comparison cell reads its row's variant outputs from the run's fold" */
      it("judges the row from the folded outputs without re-running a target", async () => {
        const { folds, cells } = compose();
        await planned(folds);
        await folds.writeProgress({ state: progress() });
        succeeds("target_a.judge", { label: "target_a" });

        const executed = await cells.execute(request(2, 2));

        expect(executed.outcome).toBe("succeeded");
        expect(engine.dispatched).toEqual(["target_a.judge"]);
        expect(executed.results.map((result) => result.kind)).toEqual(["evaluator"]);
        expect(executed.results[0]?.data).toMatchObject({
          targetId: "target_a",
          evaluatorId: "judge",
          label: "target_a",
        });
      });
    });

    describe("when the project's workflow runner is still starting", () => {
      /** @scenario "A queued experiment cell that meets a starting runner is tried again" */
      it("throws before judging, so the queue runs the comparison again", async () => {
        const { folds, cells } = compose();
        await planned(folds);
        await folds.writeProgress({ state: progress() });
        engine.starting.add("target_a.judge");

        await expect(cells.execute(request(2, 2))).rejects.toMatchObject({
          code: "workflow_runner_starting",
        });
      });
    });

    describe("when a variant produced no output", () => {
      /** @scenario "A comparison cell whose variant has no output finishes skipped with the reason" */
      it("finishes skipped with the reason in its verdict column", async () => {
        const { folds, cells } = compose();
        await planned(folds);
        await folds.writeProgress({
          state: progress({ targetOutputs: { "0:target_a": { output: { output: "4" } } } }),
        });

        const executed = await cells.execute(request(2, 2));

        expect(executed.outcome).toBe("skipped");
        expect(engine.dispatched).toEqual([]);
        expect(executed.results).toHaveLength(1);
        expect(executed.results[0]?.data).toMatchObject({
          targetId: "target_a",
          evaluatorId: "judge",
          status: "error",
        });
      });
    });

    describe("when the comparison could not be built at start", () => {
      /** @scenario "A comparison that cannot be built finishes skipped without waiting" */
      it("finishes skipped with the reason, reading no progress", async () => {
        const { folds, cells } = compose();
        const plan = planWith({ evaluators: [exactMatch, judge(["target_a"])] });
        await planned(folds, {
          ...plan,
          cells: plan.cells.map((cell) =>
            cell.phase === 2
              ? { ...cell, setupSkip: { kind: "too-few-variants", variantNames: [] } }
              : cell,
          ),
        });

        const executed = await cells.execute(request(2, 2));

        expect(executed.outcome).toBe("skipped");
        expect(executed.results[0]?.data).toMatchObject({ evaluatorId: "judge", status: "error" });
      });
    });

    describe("when a target cell's results are not folded yet", () => {
      /** @scenario "A comparison cell waits until every target cell's results are folded" */
      it("throws, so the queue retries it once the fold catches up", async () => {
        const { folds, cells } = compose();
        await planned(folds);
        await folds.writeProgress({
          state: progress({ finishedCells: markFinished({ bitmap: "", ordinal: 0 }) }),
        });

        await expect(cells.execute(request(2, 2))).rejects.toThrow("not folded yet");
        expect(engine.dispatched).toEqual([]);
      });
    });
  });
});

const projectRule: ModelCost = {
  id: "cost_1",
  organizationId: "organization_1",
  projectId: "project_alpha",
  scopeType: "PROJECT",
  scopeId: "project_alpha",
  model: "my-fine-tune",
  regex: "^my-fine-tune$",
  inputCostPerToken: 0.001,
  outputCostPerToken: 0.002,
  cacheReadCostPerToken: null,
  cacheCreationCostPerToken: null,
  cacheCreation1hCostPerToken: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
};

describe("given a cell whose engine reports tokens but no cost", () => {
  /** @scenario "A cell is priced at the project's own cost rule before the catalogue" */
  it("prices the target at the project's matching rule as the custom rate", async () => {
    const priced: Record<string, unknown>[] = [];
    const { folds, cells } = compose({
      collaborating: {
        cost: ExperimentRunModelCostService.create({
          modelProviders: createApiFixture<ModelProviderApi>({
            listCosts: async () => [projectRule],
            estimateCost: ({ attrs }) => {
              priced.push(attrs);
              return 0.5;
            },
          }),
        }),
      },
    });
    await planned(folds);
    engine.answers.set("target_a", {
      type: "component_state_change",
      payload: {
        component_id: "target_a",
        execution_state: {
          status: "success",
          outputs: { output: "4" },
          metrics: { model: "my-fine-tune", prompt_tokens: 10, completion_tokens: 5 },
        },
      },
    });
    succeeds("target_a.exact", { passed: true, score: 1 });

    const executed = await cells.execute(request(0, 1));

    expect(executed.results[0]?.data).toMatchObject({ targetId: "target_a", cost: 0.5 });
    expect(priced).toEqual([
      {
        "langwatch.model.inputCostPerToken": 0.001,
        "langwatch.model.outputCostPerToken": 0.002,
      },
    ]);
  });
});

const codeAgent: AgentOverview = {
  id: "agent_code",
  name: "Uppercase",
  projectId: "project_alpha",
  type: "code",
  config: {
    inputs: [{ identifier: "input", type: "str" }],
    outputs: [{ identifier: "result", type: "str" }],
    parameters: [{ identifier: "code", type: "code", value: "return input.upper()" }],
  },
  workflowId: null,
  copiedFromAgentId: null,
  environment: null,
  ownerUserId: null,
  hostLabel: null,
  identityKey: null,
  lastSeenAt: null,
  archivedAt: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  inputFields: [],
  outputFields: [],
  fieldsResolved: true,
  parameters: [],
  owner: null,
  status: "offline",
  instances: [],
  selectable: true,
  notSelectableReason: null,
};

const codePlan = (): ExperimentRunPlan => ({
  ...planWith({
    evaluators: [],
    targets: [
      {
        id: "target_code",
        type: "agent",
        dbAgentId: "agent_code",
        inputs: [{ identifier: "input", type: "str" }],
        outputs: [{ identifier: "result", type: "str" }],
        mappings: {
          dataset_1: {
            input: {
              type: "source",
              source: "dataset",
              sourceId: "dataset_1",
              sourceField: "question",
            },
          },
        },
      },
    ],
  }),
  cells: [{ ordinal: 0, phase: 1, rowIndex: 0, targetId: "target_code", evaluatorIds: [] }],
});

/** A cell of a code target, lent whatever key the project's credential answers with. */
async function codeCell(credential: { mint: ApiKeyApi["mintAgentSandboxKey"] }) {
  const { folds, cells } = compose({
    agents: [codeAgent],
    collaborating: {
      sandboxCredentials: ExperimentRunSandboxCredentialService.create({
        apiKeys: createApiFixture<ApiKeyApi>({ mintAgentSandboxKey: credential.mint }),
      }),
    },
  });
  await planned(folds, codePlan());
  succeeds("target_code", { result: "WHAT IS 2 + 2?" });

  return cells.execute(request(0, 1));
}

describe("given a cell whose target executes code", () => {
  /** @scenario "A run lends its code the project's shared sandbox key" */
  it("lends the project's shared agent sandbox key to the dispatched workflow", async () => {
    const asked: unknown[] = [];
    const executed = await codeCell({
      mint: async (input) => {
        asked.push(input);
        return "sandbox-key";
      },
    });

    // The project's shared sandbox key: api-key decides its grain, owner and lifetime.
    expect(asked).toEqual([{ projectId: "project_alpha" }]);

    expect(executed.outcome).toBe("succeeded");
    expect(engine.sandboxKeys).toEqual(["sandbox-key"]);
  });

  /** @scenario "A run whose sandbox key cannot be minted still runs without one" */
  it("runs without a key when the mint refuses", async () => {
    const executed = await codeCell({
      mint: async () => {
        throw new Error("mint refused");
      },
    });

    expect(executed.outcome).toBe("succeeded");
    expect(engine.sandboxKeys).toEqual([undefined]);
  });
});

const workflowAgent: AgentOverview = {
  ...codeAgent,
  id: "agent_wf",
  name: "Support workflow",
  type: "workflow",
  config: { name: "Support workflow", workflow_id: "wf_1" },
  workflowId: "wf_1",
  parameters: [],
};

const savedWorkflowDsl = {
  workflow_id: "wf_1",
  spec_version: "1.4",
  name: "Support workflow",
  icon: "x",
  description: "x",
  version: "1",
  nodes: [
    { id: "entry", type: "entry", position: { x: 0, y: 0 }, data: {} },
    { id: "end", type: "end", position: { x: 0, y: 0 }, data: {} },
  ],
  edges: [],
  state: {},
};

const committedWorkflows = createApiFixture<ExecutionDataServices["workflows"]>({
  findWorkflow: async ({ workflowId }) => ({
    id: workflowId,
    name: "Support workflow",
    publishedId: "version_1",
  }),
  findVersionDsl: async () => savedWorkflowDsl,
});

describe("given a cell whose target is a workflow agent", () => {
  describe("when the experiment runs it", () => {
    /** @scenario "Running the experiment executes the underlying workflow" */
    it("executes the agent's committed workflow and reports its result, not a code validation error", async () => {
      const { folds, cells } = compose({ agents: [workflowAgent], workflows: committedWorkflows });
      await planned(folds, {
        ...codePlan(),
        targets: [
          {
            id: "target_code",
            type: "agent",
            agentType: "workflow",
            dbAgentId: "agent_wf",
            inputs: [{ identifier: "question", type: "str" }],
            outputs: [{ identifier: "output", type: "str" }],
            mappings: {},
          },
        ],
      });
      engine.flow = [
        {
          type: "execution_state_change",
          payload: {
            execution_state: {
              status: "success",
              trace_id: "trace_wf_0",
              result: { output: "4" },
              timestamps: { started_at: 1000, finished_at: 1500 },
            },
          },
        },
        { type: "done" },
      ];

      const executed = await cells.execute(request(0, 1));

      expect(engine.eventTypes).toEqual(["execute_flow"]);
      expect(executed.outcome).toBe("succeeded");
      engine.starting.add("flow");
      await expect(cells.execute(request(0, 1))).rejects.toMatchObject({
        code: "workflow_runner_starting",
      });
      expect(executed.results.map((result) => result.kind)).toEqual(["target"]);
      expect(executed.results[0]?.data).toMatchObject({
        targetId: "target_code",
        predicted: { output: "4" },
        error: null,
      });
    });
  });
});
