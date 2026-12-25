/** @see modules/experiment/specs/experiment-batch-log.feature */
import { DATASET_DEFAULT_LIMITS, type DatasetApi } from "@langwatch/dataset-contract";
import type { EvaluationApi } from "@langwatch/evaluation-contract";
import type { Experiment } from "@langwatch/experiment-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { ExperimentBatchLogService } from "../experiment-batch-log.service.ts";
import type { ExperimentFindOrCreateService } from "../experiment-find-or-create.service.ts";
import type { ExperimentService } from "../experiment.service.ts";

const PROJECT_ID = "project-1";
const DEFAULT_LIMIT = DATASET_DEFAULT_LIMITS.rowBytes;

type Runs = Pick<
  ExperimentService,
  "startExperimentRun" | "recordTargetResult" | "recordEvaluatorResult" | "completeExperimentRun"
>;

/** A batch log whose organization answers the given row limit; nothing else is reachable. */
function batchLog(rowBytes: number = DEFAULT_LIMIT) {
  const asked: string[] = [];
  const service = ExperimentBatchLogService.create({
    runLookup: createApiFixture<Pick<ExperimentFindOrCreateService, "resolve">>(),
    runs: createApiFixture<Runs>(),
    report: createApiFixture<Pick<EvaluationApi, "reportEvaluation">>(),
    limits: createApiFixture<DatasetApi>({
      getLimits: async ({ projectId }) => {
        asked.push(projectId);

        return { ...DATASET_DEFAULT_LIMITS, rowBytes };
      },
    }),
  });

  return { service, asked };
}

/** A batch log that records every write it is handed, in order. */
function recordingBatchLog() {
  const calls: [string, Record<string, unknown>][] = [];
  const record =
    (name: string) =>
    async (input: object): Promise<void> => {
      calls.push([name, { ...input }]);
    };
  const service = ExperimentBatchLogService.create({
    runLookup: {
      resolve: async (input) => {
        calls.push(["findOrCreateForRun", { ...input }]);

        return { id: "experiment-1", slug: "nightly" } as Experiment;
      },
    },
    runs: {
      startExperimentRun: record("startExperimentRun"),
      recordTargetResult: record("recordTargetResult"),
      recordEvaluatorResult: record("recordEvaluatorResult"),
      completeExperimentRun: record("completeExperimentRun"),
    },
    report: { reportEvaluation: record("reportEvaluation") },
    limits: createApiFixture<DatasetApi>(),
  });

  return { service, calls };
}

type Write = "row" | "evaluator result" | "end of the run" | "verdict";

/** A batch log over stores that take every write but the ones they are told to refuse. */
function batchLogRefusing(refused: { write: Write; index?: number }) {
  const saved: string[] = [];
  const save = async ({ write, index }: { write: Write; index?: number }): Promise<void> => {
    if (write === refused.write && index === refused.index) {
      throw new Error("connect ECONNREFUSED redis.internal:6379");
    }
    saved.push(index === undefined ? write : `${write} ${index}`);
  };
  const service = ExperimentBatchLogService.create({
    runLookup: { resolve: async () => ({ id: "experiment-1", slug: "nightly" }) as Experiment },
    runs: {
      startExperimentRun: async () => undefined,
      recordTargetResult: ({ index }) => save({ write: "row", index }),
      recordEvaluatorResult: ({ index }) => save({ write: "evaluator result", index }),
      completeExperimentRun: () => save({ write: "end of the run" }),
    },
    report: {
      reportEvaluation: ({ evaluationId }) =>
        save({ write: "verdict", index: Number(evaluationId.split("_").at(-2)) }),
    },
    limits: createApiFixture<DatasetApi>(),
  });

  return { service, saved };
}

/** Two rows with a verdict each, in the batch that ends the run: seven writes. */
const ENDING_BATCH = {
  projectId: PROJECT_ID,
  params: {
    experiment_slug: "nightly",
    run_id: "run-1",
    dataset: [
      { index: 0, entry: { input: "a" } },
      { index: 1, entry: { input: "b" } },
    ],
    evaluations: [
      { evaluator: "exact", index: 0, status: "processed" as const, score: 1 },
      { evaluator: "exact", index: 1, status: "processed" as const, score: 0 },
    ],
    timestamps: { finished_at: 1_700_000_000_000 },
  },
};

describe("given an SDK logs a batch that ends its run", () => {
  describe("when one of its writes cannot be saved", () => {
    /** @scenario "A batch that cannot be saved in full is refused as retryable" */
    it.each<{ write: Write; index?: number }>([
      { write: "row", index: 0 },
      { write: "evaluator result", index: 0 },
      { write: "end of the run" },
      { write: "verdict", index: 0 },
    ])("refuses the batch as retryable when it is a $write", async (refused) => {
      const { service } = batchLogRefusing(refused);

      await expect(service.log(ENDING_BATCH)).rejects.toMatchObject({
        code: "experiment_results_not_saved",
        httpStatus: 503,
        retryable: true,
        meta: { saved: 6, failed: 1 },
      });
    });

    /** @scenario "Everything else in a batch is still saved when one row cannot be" */
    it("saves the other rows, every verdict and the end of the run", async () => {
      const { service, saved } = batchLogRefusing({ write: "row", index: 0 });

      await expect(service.log(ENDING_BATCH)).rejects.toMatchObject({
        code: "experiment_results_not_saved",
      });

      expect(saved.toSorted()).toEqual([
        "end of the run",
        "evaluator result 0",
        "evaluator result 1",
        "row 1",
        "verdict 0",
        "verdict 1",
      ]);
    });
  });
});

describe("given an organization that sets no file limit of its own", () => {
  describe("when a batch smaller than one full dataset row is reported", () => {
    /** @scenario "A batch of results within the organization's limit is accepted" */
    it("accepts a body far above 20 MB, up to the limit itself", async () => {
      const { service, asked } = batchLog();

      await expect(
        service.assertWithinLimit({ projectId: PROJECT_ID, payloadBytes: 100 * 1024 * 1024 }),
      ).resolves.toBeUndefined();
      await expect(
        service.assertWithinLimit({ projectId: PROJECT_ID, payloadBytes: DEFAULT_LIMIT }),
      ).resolves.toBeUndefined();
      expect(asked).toEqual([PROJECT_ID, PROJECT_ID]);
    });
  });

  describe("when a batch larger than one full dataset row is reported", () => {
    /** @scenario "A batch of results above the organization's limit is refused by name" */
    it("refuses it with the organization's limit", async () => {
      const { service } = batchLog();

      await expect(
        service.assertWithinLimit({ projectId: PROJECT_ID, payloadBytes: DEFAULT_LIMIT + 1 }),
      ).rejects.toMatchObject({
        code: "evaluation_log_results_too_large",
        httpStatus: 413,
        meta: { maxBytes: DEFAULT_LIMIT },
      });
    });
  });
});

describe("given an organization whose file limit was raised", () => {
  describe("when a batch above the default limit and below its own is reported", () => {
    /** @scenario "An organization with a raised file limit reports a batch the default limit refuses" */
    it("accepts it", async () => {
      const { service } = batchLog(2 * DEFAULT_LIMIT);

      await expect(
        service.assertWithinLimit({ projectId: PROJECT_ID, payloadBytes: DEFAULT_LIMIT + 1 }),
      ).resolves.toBeUndefined();
    });
  });
});

describe("given an SDK logs a batch of evaluation results", () => {
  /** @scenario "An SDK batch is written into its experiment's run history and its verdicts reported to evaluation" */
  it("finds or creates the experiment, then starts, fills and completes its run, then reports each verdict", async () => {
    const { service, calls } = recordingBatchLog();

    await service.log({
      projectId: PROJECT_ID,
      params: {
        experiment_slug: "nightly",
        run_id: "run-1",
        dataset: [{ index: 0, entry: { input: "hello" }, predicted: { output: "hi" } }],
        evaluations: [{ evaluator: "exact", index: 0, status: "processed", score: 1 }],
        timestamps: { finished_at: 1_700_000_000_000 },
      },
    });

    expect(calls.map(([name]) => name)).toEqual([
      "findOrCreateForRun",
      "startExperimentRun",
      "recordTargetResult",
      "recordEvaluatorResult",
      "completeExperimentRun",
      "reportEvaluation",
    ]);
    expect(calls[0]?.[1]).toMatchObject({
      projectId: PROJECT_ID,
      experimentSlug: "nightly",
      experimentType: "BATCH_EVALUATION_V2",
    });
    expect(calls[3]?.[1]).toMatchObject({
      tenantId: PROJECT_ID,
      runId: "run-1",
      experimentId: "experiment-1",
      evaluatorId: "exact",
      status: "processed",
      score: 1,
    });
    expect(calls[5]?.[1]).toMatchObject({
      tenantId: PROJECT_ID,
      evaluationId: "local_eval_run-1_exact_0_",
      score: 1,
    });
  });
});

describe("given an SDK logs evaluation results for rows that produced traces", () => {
  describe("when each evaluation names its own trace", () => {
    /** @scenario "An SDK verdict is reported against the trace it names" */
    it("reports each verdict with that trace id", async () => {
      const { service, calls } = recordingBatchLog();

      await service.log({
        projectId: PROJECT_ID,
        params: {
          experiment_slug: "nightly",
          run_id: "run-1",
          dataset: [{ index: 0, entry: { input: "hello" }, trace_id: "trace-row" }],
          evaluations: [
            {
              evaluator: "toxicity",
              index: 0,
              status: "processed",
              passed: true,
              trace_id: "trace-own",
            },
          ],
        },
      });

      expect(calls.find(([name]) => name === "reportEvaluation")?.[1]).toMatchObject({
        evaluatorId: "toxicity",
        traceId: "trace-own",
      });
    });
  });

  describe("when an older SDK leaves the trace to the dataset row", () => {
    /** @scenario "An SDK verdict without a trace is reported against its dataset row's trace" */
    it("reports each verdict with the trace of the row at its index and target", async () => {
      const { service, calls } = recordingBatchLog();

      await service.log({
        projectId: PROJECT_ID,
        params: {
          experiment_slug: "nightly",
          run_id: "run-1",
          dataset: [
            { index: 0, target_id: "a", entry: {}, trace_id: "trace-0a" },
            { index: 0, target_id: "b", entry: {}, trace_id: "trace-0b" },
            { index: 1, target_id: "b", entry: {}, trace_id: "trace-1b" },
          ],
          evaluations: [
            { evaluator: "exact", index: 0, target_id: "b", status: "processed", score: 1 },
            { evaluator: "exact", index: 1, target_id: "b", status: "processed", score: 0 },
            { evaluator: "exact", index: 2, status: "processed", score: 0 },
          ],
        },
      });

      const reported = calls
        .filter(([name]) => name === "reportEvaluation")
        .map(([, input]) => input.traceId);
      expect(reported).toEqual(["trace-0b", "trace-1b", undefined]);
    });
  });

  describe("when a verdict with no target matches rows that name different traces", () => {
    /** @scenario "An SDK verdict whose matching rows name different traces is left unlinked" */
    it("reports it with no trace, and links one whose rows agree", async () => {
      const { service, calls } = recordingBatchLog();

      await service.log({
        projectId: PROJECT_ID,
        params: {
          experiment_slug: "nightly",
          run_id: "run-1",
          dataset: [
            { index: 0, target_id: "a", entry: {}, trace_id: "trace-0a" },
            { index: 0, target_id: "b", entry: {}, trace_id: "trace-0b" },
            { index: 1, target_id: "a", entry: {}, trace_id: "trace-1" },
            { index: 1, target_id: "b", entry: {}, trace_id: "trace-1" },
          ],
          evaluations: [
            { evaluator: "exact", index: 0, status: "processed", score: 1 },
            { evaluator: "exact", index: 1, status: "processed", score: 1 },
          ],
        },
      });

      const reported = calls
        .filter(([name]) => name === "reportEvaluation")
        .map(([, input]) => input.traceId);
      expect(reported).toEqual([undefined, "trace-1"]);
    });
  });

  describe("when a verdict with no target matches one traced row and one untraced row", () => {
    /** @scenario "An SDK verdict whose matching rows mix traced and untraced rows is left unlinked" */
    it("reports it with no trace", async () => {
      const { service, calls } = recordingBatchLog();

      await service.log({
        projectId: PROJECT_ID,
        params: {
          experiment_slug: "nightly",
          run_id: "run-1",
          dataset: [
            { index: 0, target_id: "a", entry: {}, trace_id: "trace-0a" },
            { index: 0, target_id: "b", entry: {} },
          ],
          evaluations: [{ evaluator: "exact", index: 0, status: "processed", score: 1 }],
        },
      });

      expect(calls.find(([name]) => name === "reportEvaluation")?.[1]).toMatchObject({
        traceId: undefined,
      });
    });
  });

  describe("when a verdict carries an empty or all-zero trace id", () => {
    /** @scenario "An SDK verdict with an empty or all-zero trace id is reported against its row's trace" */
    it("reports it with the trace of its row", async () => {
      const { service, calls } = recordingBatchLog();

      await service.log({
        projectId: PROJECT_ID,
        params: {
          experiment_slug: "nightly",
          run_id: "run-1",
          dataset: [
            { index: 0, entry: {}, trace_id: "trace-0" },
            { index: 1, entry: {}, trace_id: "trace-1" },
          ],
          evaluations: [
            { evaluator: "exact", index: 0, status: "processed", score: 1, trace_id: "" },
            {
              evaluator: "exact",
              index: 1,
              status: "processed",
              score: 1,
              trace_id: "0".repeat(32),
            },
          ],
        },
      });

      const reported = calls
        .filter(([name]) => name === "reportEvaluation")
        .map(([, input]) => input.traceId);
      expect(reported).toEqual(["trace-0", "trace-1"]);
    });
  });

  describe("when the verdict's dataset row arrived in an earlier upload part", () => {
    /** @scenario "An SDK verdict whose row arrived in an earlier upload part is left unlinked" */
    it("reports it with no trace", async () => {
      const { service, calls } = recordingBatchLog();

      await service.log({
        projectId: PROJECT_ID,
        params: {
          experiment_slug: "nightly",
          run_id: "run-1",
          dataset: [{ index: 0, entry: {}, trace_id: "trace-0" }],
        },
      });
      await service.log({
        projectId: PROJECT_ID,
        params: {
          experiment_slug: "nightly",
          run_id: "run-1",
          evaluations: [{ evaluator: "exact", index: 0, status: "processed", score: 1 }],
        },
      });

      expect(calls.find(([name]) => name === "reportEvaluation")?.[1]).toMatchObject({
        traceId: undefined,
      });
    });
  });

  describe("when a batch carries thousands of rows and verdicts", () => {
    /** @scenario "A large SDK batch matches each verdict to its row without rescanning the dataset" */
    it("reads each row's index a bounded number of times, not once per verdict", async () => {
      const { service, calls } = recordingBatchLog();
      const size = 2_000;
      let indexReads = 0;
      const dataset = Array.from({ length: size }, (_, i) => {
        const row = { entry: {}, trace_id: `trace-${i}` };
        Object.defineProperty(row, "index", {
          enumerable: true,
          get: () => {
            indexReads += 1;
            return i;
          },
        });
        return row as typeof row & { index: number };
      });

      await service.log({
        projectId: PROJECT_ID,
        params: {
          experiment_slug: "nightly",
          run_id: "run-1",
          dataset,
          evaluations: Array.from({ length: size }, (_, i) => ({
            evaluator: "exact",
            index: i,
            status: "processed" as const,
            score: 1,
          })),
        },
      });

      const reported = calls.filter(([name]) => name === "reportEvaluation");
      expect(reported.at(-1)?.[1]).toMatchObject({ traceId: `trace-${size - 1}` });
      expect(indexReads).toBeLessThan(size * 10);
    });
  });
});
