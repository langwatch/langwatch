/**
 * Run frames are numbered by the fold, but Redis pub/sub may deliver them out of order.
 * @see modules/experiment/specs/experiment-workbench-stream-order.feature
 */
import type {
  EvaluationV3Event,
  EvaluationsV3State,
  ExecutionSummary,
} from "@langwatch/experiment-contract";
import { createInitialResults, createInitialUIState } from "@langwatch/experiment-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import type { ExperimentRunStreamMessage } from "../../../../repositories/experiment-run-event-stream.repository.ts";
import { MemoryExperimentRunActivityRepository } from "../../../../repositories/memory/memory.experiment-run-activity.repository.ts";
import { MemoryExperimentRunEventStreamRepository } from "../../../../repositories/memory/memory.experiment-run-event-stream.repository.ts";
import { MemoryExperimentRunFoldRepository } from "../../../../repositories/memory/memory.experiment-run-fold.repository.ts";
import { MemoryExperimentRunAbortRepository } from "../../../../repositories/memory/memory.experiment.repositories.ts";
import type { ExecutionDataServices } from "../../../../services/experiment-execution-data.service.ts";
import type { ExperimentService } from "../../../../services/experiment.service.ts";
import { ExperimentRunConcurrencyService } from "../../../run/services/experiment-run-concurrency.service.ts";
import {
  ExperimentWorkbenchPipelineRunService,
  type PipelineRunStart,
} from "../experiment-workbench-pipeline-run.service.ts";

const PROJECT = "project-stream-order";
const RUN = "run-stream-order";

const state: EvaluationsV3State = {
  name: "Evaluation",
  datasets: [],
  activeDatasetId: "",
  targets: [],
  evaluators: [],
  results: createInitialResults(),
  pendingSavedChanges: {},
  ui: createInitialUIState(),
};

const run: PipelineRunStart = {
  start: {
    tenantId: PROJECT,
    occurredAt: 0,
    runId: RUN,
    experimentId: "",
    workflowVersionId: null,
    total: 1,
    targets: [],
  },
  actor: undefined,
  data: {
    datasetRows: [{ question: "Is this answer complete?" }],
    datasetColumns: [{ id: "question", name: "question", type: "string" }],
    loadedPrompts: new Map(),
    loadedAgents: new Map(),
    loadedEvaluators: new Map(),
    loadedWorkflows: new Map(),
  },
  state,
  carriedOverCells: [],
  reportContext: { projectId: PROJECT },
};

const summary: ExecutionSummary = {
  runId: RUN,
  totalCells: 1,
  completedCells: 1,
  failedCells: 0,
  duration: 1,
  timestamps: { startedAt: 1, finishedAt: 2 },
};

const start: ExperimentRunStreamMessage = {
  seq: 1,
  frame: { type: "execution_started", runId: RUN, total: 1 },
};
const result: ExperimentRunStreamMessage = {
  seq: 2,
  frame: { type: "target_result", rowIndex: 0, targetId: "prompt-1", output: "answer" },
};
const progress: ExperimentRunStreamMessage = {
  seq: 3,
  frame: { type: "progress", completed: 1, total: 1 },
};
const done: ExperimentRunStreamMessage = {
  seq: 4,
  frame: { type: "done", summary },
};

async function streamed(messages: ExperimentRunStreamMessage[]): Promise<EvaluationV3Event[]> {
  const stream = MemoryExperimentRunEventStreamRepository.create();
  const runs = ExperimentWorkbenchPipelineRunService.create({
    experiments: createApiFixture<ExperimentService>({}, "experiments"),
    observer: { recordExperimentRan: vi.fn(), reportError: vi.fn() },
    runs: {
      commands: {
        startExperimentRun: async () => {
          for (const message of messages) await stream.publish({ runId: RUN, ...message });
        },
        completeExperimentRun: async () => undefined,
        abortExperimentRun: async () => undefined,
      },
      stream,
      folds: MemoryExperimentRunFoldRepository.create(),
      abort: MemoryExperimentRunAbortRepository.create(),
      publicBaseUrl: undefined,
      services: createApiFixture<ExecutionDataServices>({}, "services"),
      ownership: { assertConnectedAgentsRunnable: async () => undefined },
      concurrency: ExperimentRunConcurrencyService.create({
        activity: MemoryExperimentRunActivityRepository.create(),
        config: { runConcurrency: 10, projectCellBudget: 24 },
      }),
      refusals: {},
    },
  });
  const received: EvaluationV3Event[] = [];
  for await (const frame of runs.streamRun(run)) received.push(frame);
  return received;
}

const expectedTypes = ["execution_started", "target_result", "progress", "done"];

describe("ExperimentWorkbenchPipelineRunService folded frame ordering", () => {
  /** @scenario "Out-of-order folded frames reach the browser in sequence" */
  it("emits a delayed target result before the later progress", async () => {
    const frames = await streamed([start, progress, result, done]);
    expect(frames.map((frame) => frame.type)).toEqual(expectedTypes);
    expect(frames[1]).toMatchObject({ type: "target_result", output: "answer" });
  });

  /** @scenario "Redelivered folded frames reach the browser once" */
  it("does not emit an already received result or an early duplicate twice", async () => {
    const frames = await streamed([start, progress, result, progress, result, done]);
    expect(frames.map((frame) => frame.type)).toEqual(expectedTypes);
    expect(frames).toHaveLength(4);
  });

  /** @scenario "Completion waits for all earlier result frames" */
  it("holds an early terminal event until both missing results arrive", async () => {
    const frames = await streamed([start, done, progress, result]);
    expect(frames.map((frame) => frame.type)).toEqual(expectedTypes);
    expect(frames.at(-1)).toMatchObject({ type: "done" });
  });
});
