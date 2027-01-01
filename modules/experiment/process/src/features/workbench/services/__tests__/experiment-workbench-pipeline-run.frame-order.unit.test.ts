/**
 * A run's frames as its page receives them, however the worker's parallel jobs publish them.
 * @see modules/experiment/specs/experiment-run-loop.feature
 */
import type { EvaluationV3Event } from "@langwatch/experiment-contract";
import { createInitialResults, createInitialUIState } from "@langwatch/experiment-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ExperimentRunEventStreamRepository } from "../../../../repositories/experiment-run-event-stream.repository.ts";
import type {
  ExperimentRunFoldRepository,
  ExperimentRunProgressState,
} from "../../../../repositories/experiment-run-fold.repository.ts";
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

const RESULTS = Object.fromEntries(
  [0, 1, 2].map((rowIndex) => [`target:${rowIndex}:target_1`, answer(rowIndex)]),
);

const progressWith = (
  kept: readonly number[],
  resultFrames: ExperimentRunProgressState["resultFrames"] = {},
): ExperimentRunProgressState => ({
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
  resultFrames,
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
  readMs = 0,
  publishedLater = [],
  resultFrames = {},
}: {
  published: readonly number[];
  kept?: readonly number[];
  /** How long each read of the run's progress takes. */
  readMs?: number;
  /** Frames published `atMs` after the run started. */
  publishedLater?: readonly { atMs: number; seq: number }[];
  /** Every result the run's progress stores. */
  resultFrames?: ExperimentRunProgressState["resultFrames"];
}): Promise<EvaluationV3Event[]> {
  const stream = MemoryExperimentRunEventStreamRepository.create();
  const folds = MemoryExperimentRunFoldRepository.create();
  if (kept.length > 0) await folds.writeProgress({ state: progressWith(kept, resultFrames) });
  if (readMs > 0) {
    const readRunProgress = folds.readRunProgress.bind(folds);
    vi.spyOn(folds, "readRunProgress").mockImplementation(async (input) => {
      await new Promise((resolve) => setTimeout(resolve, readMs));
      return readRunProgress(input);
    });
  }
  for (const { atMs, seq } of publishedLater) {
    setTimeout(() => void stream.publish({ runId: RUN, seq, frame: FRAMES[seq - 1]! }), atMs);
  }
  const runs = pipelineRuns({
    stream,
    folds,
    onStart: async () => {
      for (const seq of published) {
        await stream.publish({ runId: RUN, seq, frame: FRAMES[seq - 1]! });
      }
    },
  });
  return framesOf(runs.streamRun(run));
}

/** The run service over a stream and folds held in memory. */
function pipelineRuns({
  stream,
  folds,
  onStart = async () => undefined,
}: {
  stream: ExperimentRunEventStreamRepository;
  folds: ExperimentRunFoldRepository;
  onStart?: () => Promise<void>;
}): ExperimentWorkbenchPipelineRunService {
  return ExperimentWorkbenchPipelineRunService.create({
    experiments: createApiFixture<ExperimentService>({}, "experiments"),
    observer: { recordExperimentRan: vi.fn(), reportError: vi.fn() },
    runs: {
      commands: {
        startExperimentRun: onStart,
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
}

/** What a stream sent once 20 seconds have passed. */
async function framesOf(events: AsyncIterable<EvaluationV3Event>): Promise<EvaluationV3Event[]> {
  const frames: EvaluationV3Event[] = [];
  const reading = (async () => {
    for await (const frame of events) frames.push(frame);
  })();
  await vi.advanceTimersByTimeAsync(20_000);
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

  /** @scenario "A run whose last frame never arrives still ends its stream" */
  it("ends from the run's progress when the last frame is never published", async () => {
    const frames = await streamed({
      published: [1, 2, 3, 4, 5, 6, 7],
      kept: [1, 2, 3, 4, 5, 6, 7, 8],
    });

    expect(frames).toEqual(FRAMES);
  });

  /** @scenario "Frames that arrive while the run's progress is read keep their order" */
  it("waits for a frame in a gap that opened while the progress was read", async () => {
    const frames = await streamed({
      published: [1, 3],
      kept: [1, 2, 3],
      readMs: 500,
      publishedLater: [
        { atMs: 1_100, seq: 2 },
        { atMs: 1_200, seq: 5 },
        { atMs: 1_700, seq: 4 },
        { atMs: 1_800, seq: 6 },
        { atMs: 1_900, seq: 7 },
        { atMs: 2_000, seq: 8 },
      ],
    });

    expect(frames).toEqual(FRAMES);
  });

  /** @scenario "Frames that arrive while the run's progress is read keep their order" */
  it("goes on without a missing frame when the progress is not read in time", async () => {
    const frames = await streamed({
      published: [1, 2, 4, 5, 6, 7, 8],
      kept: [1, 2, 3, 4, 5, 6, 7, 8],
      readMs: 3_600_000,
    });

    expect(frames).toEqual(FRAMES.filter((_frame, index) => index !== 2));
  });

  /** @scenario "A frame that arrives after the stream went on without it is still sent" */
  it("sends a passed-over result as soon as it arrives", async () => {
    const frames = await streamed({
      published: [1, 2, 4],
      publishedLater: [
        { atMs: 2_000, seq: 3 },
        { atMs: 3_000, seq: 5 },
        { atMs: 3_100, seq: 6 },
        { atMs: 3_200, seq: 7 },
        { atMs: 3_300, seq: 8 },
      ],
    });

    expect(frames).toEqual([...FRAMES.slice(0, 2), FRAMES[3], FRAMES[2], ...FRAMES.slice(4)]);
  });

  /** @scenario "A late result that arrives with the run's last frame is sent before it" */
  it("sends a result that arrives while the stored results are read for the end", async () => {
    const frames = await streamed({
      published: [1, 2, 4, 5, 6, 7],
      // Something to read, so the read takes its time, but not the missing result.
      kept: [1],
      readMs: 500,
      publishedLater: [
        { atMs: 3_000, seq: 8 },
        { atMs: 3_200, seq: 3 },
      ],
    });

    expect(frames).toEqual([
      ...FRAMES.filter((_frame, index) => index !== 2 && index !== 7),
      answer(1),
      FRAMES[7],
    ]);
  });

  /** @scenario "A result the stream never carried is sent before the run's last frame" */
  it("fills the result it missed from the stored ones, before done", async () => {
    const frames = await streamed({
      published: [1, 2, 4, 5, 6, 7, 8],
      kept: [8],
      resultFrames: RESULTS,
    });

    expect(frames).toEqual([
      ...FRAMES.filter((_frame, index) => index !== 2 && index !== 7),
      answer(1),
      FRAMES[7],
    ]);
  });

  /** @scenario "A stream that fails after the run started does not say that the run failed" */
  it("names the run and ends without an error frame when its records cannot be written", async () => {
    const folds = MemoryExperimentRunFoldRepository.create();
    vi.spyOn(folds, "recordRunStart").mockRejectedValue(new Error("connection lost"));
    const runs = pipelineRuns({
      stream: MemoryExperimentRunEventStreamRepository.create(),
      folds,
    });
    const ran = {
      userId: "user_1",
      projectId: "project_1",
      experimentId: undefined,
      isFullRun: true,
    };

    expect(await framesOf(runs.streamRun({ ...run, ran }))).toEqual([FRAMES[0]]);
  });
});

describe("a run whose page lost its stream", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** @scenario "A page that lost its stream gets the run's results and its next frames" */
  it("sends the stored results and progress, then each frame after them", async () => {
    const stream = MemoryExperimentRunEventStreamRepository.create();
    const folds = MemoryExperimentRunFoldRepository.create();
    await folds.writeProgress({
      state: {
        ...progressWith([1, 2, 3, 4], { "target:0:target_1": answer(0) }),
        status: "running",
        progress: 1,
        seq: 4,
      },
    });
    for (const [index, seq] of [4, 5, 6, 7, 8].entries()) {
      setTimeout(
        () => void stream.publish({ runId: RUN, seq, frame: FRAMES[seq - 1]! }),
        100 * (index + 1),
      );
    }

    const runs = pipelineRuns({ stream, folds });
    const frames = await framesOf(runs.followRun({ runId: RUN, total: 3 }));

    expect(frames).toEqual(FRAMES);
  });

  /** @scenario "Following a run that already ended answers its results and its end" */
  it("sends every stored result and the end of a run that is over", async () => {
    const folds = MemoryExperimentRunFoldRepository.create();
    await folds.writeProgress({ state: progressWith([7, 8], RESULTS) });

    const runs = pipelineRuns({
      stream: MemoryExperimentRunEventStreamRepository.create(),
      folds,
    });

    expect(await framesOf(runs.followRun({ runId: RUN, total: 3 }))).toEqual([
      FRAMES[0],
      answer(0),
      answer(1),
      answer(2),
      progress(3),
      FRAMES[7],
    ]);
  });
});
