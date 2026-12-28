/**
 * A run's frames as its page receives them, however the worker's parallel jobs publish them.
 * @see modules/experiment/specs/experiment-run-loop.feature
 */
import type { EvaluationV3Event } from "@langwatch/experiment-contract";
import { createInitialResults, createInitialUIState } from "@langwatch/experiment-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ExperimentRunProgressState } from "../../../../repositories/experiment-run-fold.repository.ts";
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

const RUN = "run_three_rows";

const run: PipelineRunStart = {
  start: {
    tenantId: "project_1",
    occurredAt: 0,
    runId: RUN,
    experimentId: "",
    workflowVersionId: null,
    total: 3,
    targets: [],
  },
  actor: undefined,
  data: {
    datasetRows: [{ question: "one" }, { question: "two" }, { question: "three" }],
    datasetColumns: [{ id: "col_1", name: "question", type: "string" }],
    loadedPrompts: new Map(),
    loadedAgents: new Map(),
    loadedEvaluators: new Map(),
    loadedWorkflows: new Map(),
  },
  state: {
    name: "Evaluation",
    datasets: [],
    activeDatasetId: "",
    targets: [],
    evaluators: [],
    results: createInitialResults(),
    pendingSavedChanges: {},
    ui: createInitialUIState(),
  },
  carriedOverCells: [],
  reportContext: {},
};

const answer = (rowIndex: number): EvaluationV3Event => ({
  type: "target_result",
  rowIndex,
  targetId: "target_1",
  output: `answer ${rowIndex}`,
});
const progress = (completed: number): EvaluationV3Event => ({
  type: "progress",
  completed,
  total: 3,
});

/** The frames of a run over three rows, as the fold numbers them from 1. */
const FRAMES: EvaluationV3Event[] = [
  { type: "execution_started", runId: RUN, total: 3 },
  answer(0),
  answer(1),
  progress(1),
  answer(2),
  progress(2),
  progress(3),
  {
    type: "done",
    summary: {
      runId: RUN,
      totalCells: 3,
      completedCells: 3,
      failedCells: 0,
      duration: 5,
      timestamps: { startedAt: 0, finishedAt: 5 },
    },
  },
];

const progressWith = (kept: readonly number[]): ExperimentRunProgressState => ({
  projectId: "project_1",
  runId: RUN,
  experimentId: "",
  experimentSlug: "evaluation",
  status: "completed",
  progress: 3,
  total: 3,
  startedAt: 0,
  recentEvents: kept.map((seq) => ({ seq, eventId: `event_${seq}`, frame: FRAMES[seq - 1]! })),
  seq: FRAMES.length,
  failed: 0,
  persistResults: false,
  resultFrames: {},
  planned: true,
  phaseOneCells: 3,
  evaluators: {},
  finishedCells: "",
  targetOutputs: {},
  traceIds: {},
  evaluatorScores: {},
  CreatedAt: 0,
  UpdatedAt: 0,
  LastEventOccurredAt: 0,
});

/** What the page is sent when the worker publishes the frames numbered `published`, in order. */
async function streamed({
  published,
  kept = [],
}: {
  published: readonly number[];
  kept?: readonly number[];
}): Promise<EvaluationV3Event[]> {
  const stream = MemoryExperimentRunEventStreamRepository.create();
  const folds = MemoryExperimentRunFoldRepository.create();
  if (kept.length > 0) await folds.writeProgress({ state: progressWith(kept) });
  const runs = ExperimentWorkbenchPipelineRunService.create({
    experiments: createApiFixture<ExperimentService>({}, "experiments"),
    observer: { recordExperimentRan: vi.fn(), reportError: vi.fn() },
    runs: {
      commands: {
        startExperimentRun: async () => {
          for (const seq of published) {
            await stream.publish({ runId: RUN, seq, frame: FRAMES[seq - 1]! });
          }
        },
        completeExperimentRun: async () => undefined,
        abortExperimentRun: async () => undefined,
      },
      stream,
      folds,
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

  const frames: EvaluationV3Event[] = [];
  const reading = (async () => {
    for await (const frame of runs.streamRun(run)) frames.push(frame);
  })();
  await vi.advanceTimersByTimeAsync(5_000);
  await reading;
  return frames;
}

describe("a streamed run over three rows that answer at the same moment", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** @scenario "Rows that finish together all reach the run's stream" */
  it.each([
    ["later rows first", [1, 3, 5, 6, 4, 7, 2, 8]],
    ["the end first", [8, 7, 6, 5, 4, 3, 2, 1]],
    ["one frame twice", [1, 2, 2, 4, 3, 3, 5, 6, 7, 8]],
  ])("sends each frame once, in order, when they arrive with %s", async (_order, published) => {
    expect(await streamed({ published })).toEqual(FRAMES);
  });

  /** @scenario "A frame that never arrives is read from the run's progress" */
  it("reads a frame that was never published from the run's progress", async () => {
    const frames = await streamed({
      published: [1, 2, 4, 5, 6, 7, 8],
      kept: [1, 2, 3, 4, 5, 6, 7, 8],
    });

    expect(frames).toEqual(FRAMES);
  });

  /** @scenario "A frame that never arrives is read from the run's progress" */
  it("still ends when the run's progress no longer keeps the missing frame", async () => {
    const frames = await streamed({ published: [1, 2, 4, 6, 7, 8], kept: [5, 6, 7, 8] });

    expect(frames).toEqual(FRAMES.filter((_frame, index) => index !== 2));
  });
});
