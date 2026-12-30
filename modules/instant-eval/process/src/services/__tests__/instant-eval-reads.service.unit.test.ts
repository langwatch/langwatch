/**
 * Reading a run back: every judgement read is bounded by the run's own
 * timestamps, which is what prunes partitions instead of walking the table.
 * @see modules/instant-eval/specs/instant-eval-api.feature
 */

import { HandledError } from "@langwatch/handled-error";
import {
  InstantEvalRunNotFoundError,
  InstantEvalRunNotVisibleError,
} from "@langwatch/instant-eval-contract";
import { type Instant, Temporal } from "@langwatch/time";
import { beforeEach, describe, expect, it } from "vitest";

import { AT, instantEvalRunRow } from "../../__tests__/instant-eval.fixtures.ts";
import { INSTANT_EVAL_STALL_THRESHOLD_MS } from "../../eventing/instant-eval-processing-data.process.ts";
import type {
  InstantEvalJudgmentPage,
  InstantEvalJudgmentQuery,
  InstantEvalJudgmentSampleQuery,
  InstantEvalJudgmentsRepository,
} from "../../repositories/instant-eval-judgments.repository.ts";
import { MemoryInstantEvalRunRepository } from "../../repositories/memory/memory.instant-eval-run.repository.ts";
import { INSTANT_EVAL_STALL_READ_GRACE_MS } from "../../rules/instant-eval-run-stall.rules.ts";
import { InstantEvalReadsService } from "../instant-eval-reads.service.ts";

const NOW = Temporal.Instant.from("2026-09-18T12:00:00Z");

/** A judgements store that records what it was asked and answers nothing. */
class RecordingJudgments implements InstantEvalJudgmentsRepository {
  readonly pages: InstantEvalJudgmentQuery[] = [];

  async countUsage(): Promise<number> {
    return 0;
  }

  async eraseTraces(): Promise<void> {}

  async insert(): Promise<void> {
    // Nothing is written by a read.
  }

  async getPage(query: InstantEvalJudgmentQuery): Promise<InstantEvalJudgmentPage> {
    this.pages.push(query);
    return { judgments: [] };
  }

  async findSample(_query: InstantEvalJudgmentSampleQuery): Promise<[]> {
    return [];
  }
}

let runs: MemoryInstantEvalRunRepository;
let judgments: RecordingJudgments;
let reads: InstantEvalReadsService;

beforeEach(() => {
  runs = MemoryInstantEvalRunRepository.create(() => AT);
  judgments = new RecordingJudgments();
  reads = InstantEvalReadsService.create({ runs, judgments, now: () => NOW });
});

const store = (row = instantEvalRunRow()) => runs.write(row);

describe("given a run of this project", () => {
  describe("when it is read by id", () => {
    it("answers the row", async () => {
      await store();

      const row = await reads.getRun({ projectId: "project-1", runId: "run-1" });

      expect(row.id).toBe("run-1");
    });

    /** @scenario "A read of a run the project does not hold stays a customer's not-found" */
    it("keeps the customer's not-found error, never the retryable not-visible one", async () => {
      const refusal = await reads
        .getRun({ projectId: "project-2", runId: "run-1" })
        .catch((error: unknown) => error);

      expect(refusal).toBeInstanceOf(InstantEvalRunNotFoundError);
      expect(refusal).not.toBeInstanceOf(InstantEvalRunNotVisibleError);
      expect(refusal).toMatchObject({ fault: "customer", httpStatus: 404 });
    });

    it("refuses another project's run by name rather than answering it", async () => {
      await store();

      const refusal = await reads
        .getRun({ projectId: "project-2", runId: "run-1" })
        .catch((error: unknown) => error);

      expect(refusal).toBeInstanceOf(HandledError);
      expect(refusal instanceof HandledError ? refusal.code : "").toBe("instant_eval_not_found");
    });
  });

  describe("when its results are paged", () => {
    it("bounds the read by the run's own window and passes the narrowing through", async () => {
      const startedAt = Temporal.Instant.from("2026-09-18T10:30:00Z");
      const finishedAt = Temporal.Instant.from("2026-09-18T11:00:00Z");
      await store(instantEvalRunRow({ startedAt, finishedAt, status: "FINISHED" }));

      await reads.getResultsPage({
        projectId: "project-1",
        runId: "run-1",
        limit: 50,
        questionId: "annoyed",
        isMatched: true,
      });

      expect(judgments.pages).toHaveLength(1);
      expect(judgments.pages[0]).toMatchObject({
        projectId: "project-1",
        runId: "run-1",
        limit: 50,
        questionId: "annoyed",
        matched: true,
      });
      expect(judgments.pages[0]?.writtenFrom).toBe(startedAt);
      expect(judgments.pages[0]?.writtenUntil).toBe(finishedAt);
    });

    it("bounds a run still going at creation and at now", async () => {
      await store(instantEvalRunRow({ startedAt: null, finishedAt: null }));

      await reads.getResultsPage({ projectId: "project-1", runId: "run-1", limit: 50 });

      expect(judgments.pages[0]?.writtenFrom).toBe(AT);
      expect(judgments.pages[0]?.writtenUntil).toBe(NOW);
    });

    it("refuses a run of another project before reading any judgement", async () => {
      await store();

      await expect(
        reads.getResultsPage({ projectId: "project-2", runId: "run-1", limit: 50 }),
      ).rejects.toBeInstanceOf(HandledError);
      expect(judgments.pages).toEqual([]);
    });
  });
});

describe("given the runs a client is looking at", () => {
  describe("when their progress is read", () => {
    it("answers the counters of the ones it may read and drops the rest", async () => {
      await store(instantEvalRunRow({ id: "run-1", updatedAt: NOW }));
      await store(instantEvalRunRow({ id: "run-2", projectId: "project-2", updatedAt: NOW }));

      const progress = await reads.findRunProgress({
        projectId: "project-1",
        runIds: ["run-1", "run-2", "run-missing"],
      });

      expect(progress.map((one) => one.id)).toEqual(["run-1"]);
      expect(progress[0]).toMatchObject({ status: "running", progress: 40, matched: 12 });
    });
  });

  describe("when the project's runs are listed", () => {
    it("answers an empty list for a project with none", async () => {
      expect(await reads.findRuns({ projectId: "project-3", limit: 10 })).toEqual([]);
    });
  });
});

/** Past the bound after which the run's own watchdog fails a run that stopped moving. */
const STALLED_SINCE = NOW.subtract({
  milliseconds: INSTANT_EVAL_STALL_THRESHOLD_MS + INSTANT_EVAL_STALL_READ_GRACE_MS + 1,
});

/** A run whose request a paused or drained queue held back, so no event ever moved it. */
function neverStarted(createdAt: Instant) {
  return instantEvalRunRow({
    status: "QUEUED",
    total: null,
    progress: 0,
    matched: null,
    startedAt: null,
    createdAt,
    updatedAt: createdAt,
  });
}

describe("given a run whose start never reached the pipeline", () => {
  describe("when it is read past the stall bound", () => {
    /** @scenario "A run whose start never reached the pipeline reads as stalled" */
    it("reads as failed with the stalled reason, not as queued", async () => {
      await store(neverStarted(STALLED_SINCE));

      const row = await reads.getRun({ projectId: "project-1", runId: "run-1" });

      expect(row).toMatchObject({ status: "FAILED", error: "instant_eval_stalled" });
    });

    /** @scenario "A run whose start never reached the pipeline reads as stalled" */
    it("reports the same failure in the progress a client polls and in the list", async () => {
      await store(neverStarted(STALLED_SINCE));

      const [progress] = await reads.findRunProgress({ projectId: "project-1", runIds: ["run-1"] });
      const [listed] = await reads.findRuns({ projectId: "project-1", limit: 10 });

      expect(progress).toMatchObject({ status: "failed", error: "instant_eval_stalled" });
      expect(listed).toMatchObject({ status: "FAILED", error: "instant_eval_stalled" });
    });
  });

  describe("when it is read inside the stall bound", () => {
    it("still reads as queued", async () => {
      await store(neverStarted(NOW.subtract({ minutes: 1 })));

      const row = await reads.getRun({ projectId: "project-1", runId: "run-1" });

      expect(row).toMatchObject({ status: "QUEUED", error: null });
    });
  });

  describe("when it is read just past the pipeline's bound", () => {
    /** @scenario "A run whose start never reached the pipeline reads as stalled" */
    it("still reads as queued, so a request landing now can still start it", async () => {
      await store(
        neverStarted(NOW.subtract({ milliseconds: INSTANT_EVAL_STALL_THRESHOLD_MS + 1 })),
      );

      const row = await reads.getRun({ projectId: "project-1", runId: "run-1" });

      expect(row).toMatchObject({ status: "QUEUED", error: null });
    });
  });
});

describe("given a running run whose row stopped moving", () => {
  describe("when it is read past the stall bound", () => {
    /** @scenario "A running run whose row stopped moving reads as stalled" */
    it("reads as failed with the stalled reason and keeps the counters it reached", async () => {
      await store(instantEvalRunRow({ updatedAt: STALLED_SINCE }));

      const row = await reads.getRun({ projectId: "project-1", runId: "run-1" });

      expect(row).toMatchObject({
        status: "FAILED",
        error: "instant_eval_stalled",
        progress: 40,
        priceUsd: 0.000_229_3,
      });
    });
  });

  describe("when it already finished", () => {
    it("reads as it finished, however old", async () => {
      await store(instantEvalRunRow({ status: "FINISHED", updatedAt: STALLED_SINCE }));

      const row = await reads.getRun({ projectId: "project-1", runId: "run-1" });

      expect(row).toMatchObject({ status: "FINISHED", error: null });
    });
  });
});
