/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-review.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryEvaluationBatchWindowRepository } from "../../../../repositories/memory/memory.evaluation-batch-window.repository.ts";
import { MemoryEvaluationRunRepository } from "../../../../repositories/memory/memory.evaluation-run.repository.ts";
import { MemoryOnlineEvaluationResultsRepository } from "../../../../repositories/memory/memory.online-evaluation-results.repository.ts";
import {
  ANN,
  BEN,
  itemsOf,
  MONITOR_ID,
  NOW,
  PROJECT_ID,
  runOf,
  setUpReviews,
} from "./evaluation-review.fixture.ts";

const EVALUATION = { projectId: PROJECT_ID, monitorId: MONITOR_ID };
const DAY_MS = 86_400_000;

function setUpBatch({ size = 60 }: { size?: number } = {}) {
  const sample = itemsOf(size);
  const runs = sample.map(({ evaluationId, traceId }) => runOf({ evaluationId, traceId }));
  const set = setUpReviews({ sample, runs });
  const agreeWith = async (batchId: string, from: number, to: number) => {
    for (let index = from; index <= to; index += 1) {
      await set.batches.agree(
        { projectId: PROJECT_ID, batchId, evaluationId: `evaluation-${index}` },
        ANN,
      );
    }
  };
  const correct = (index: number, by = BEN) =>
    set.corrections.correct(
      {
        projectId: PROJECT_ID,
        evaluationId: `evaluation-${index}`,
        correction: { passed: false },
        note: "",
      },
      by,
    );
  return { ...set, agreeWith, correct };
}

/** One batch window that judged trace-1 twice and trace-2 once, as stored. */
async function setUpJudgedTwice() {
  const windows = MemoryEvaluationBatchWindowRepository.create();
  const runs = MemoryEvaluationRunRepository.create();
  const periodEndMs = Date.parse(NOW) - DAY_MS;
  await windows.claim({
    projectId: PROJECT_ID,
    monitorId: MONITOR_ID,
    periodStartMs: periodEndMs - DAY_MS,
    periodEndMs,
    nowMs: periodEndMs,
    byConversation: false,
  });
  const judged = [
    { evaluationId: "older", traceId: "trace-1", at: periodEndMs - 2 },
    { evaluationId: "newer", traceId: "trace-1", at: periodEndMs - 1 },
    { evaluationId: "other", traceId: "trace-2", at: periodEndMs - 1 },
  ];
  for (const { at, ...ids } of judged) {
    const data = runOf({
      ...ids,
      evaluatorVersion: 3,
      origin: "online",
      batchPeriodEnd: periodEndMs,
      createdAt: at,
      scheduledAt: at,
      updatedAt: at,
    });
    await runs.upsert({ tenantId: PROJECT_ID, data });
  }
  const results = MemoryOnlineEvaluationResultsRepository.create({ runs });
  return setUpReviews({ stored: { results, windows } });
}

describe("Feature: People review what an online evaluation answered in batches", () => {
  describe("given 60 results of the judge's current version", () => {
    /** @scenario "A review batch samples the version's recent results" */
    it("starts a batch of 40 of them, each with the answer it gave", async () => {
      const { batches, sampled } = setUpBatch();

      const started = await batches.startBatch(EVALUATION, ANN);

      expect(started.size).toBe(40);
      expect(sampled).toEqual([expect.objectContaining({ version: 3, limit: 40 })]);
      const [query] = sampled;
      expect((query?.endMs ?? 0) - (query?.startMs ?? 0)).toBe(30 * DAY_MS + 1);
      const { openBatch } = await batches.getReviews(EVALUATION, ANN);
      expect(openBatch).toMatchObject({
        id: started.batchId,
        evaluatorVersion: 3,
        people: ["Ann"],
        size: 40,
        reviewed: 0,
        required: 20,
      });
      expect(openBatch?.items[0]).toEqual({
        evaluationId: "evaluation-1",
        traceId: "trace-1",
        passed: true,
        score: null,
        label: null,
        review: null,
      });
    });

    /** @scenario "One batch is open at a time" */
    it("gives another person the open batch, at the same moment too", async () => {
      const { batches } = setUpBatch();

      const [first, second] = await Promise.all([
        batches.startBatch(EVALUATION, ANN),
        batches.startBatch(EVALUATION, BEN),
      ]);

      expect(second).toEqual(first);
      expect(await batches.startBatch(EVALUATION, BEN)).toEqual(first);
    });
  });

  describe("given a batch window that judged one trace twice", () => {
    /** @scenario "An item judged twice in one batch window is sampled once" */
    it("samples its later result alone", async () => {
      const { batches } = await setUpJudgedTwice();

      await batches.startBatch(EVALUATION, ANN);

      const { openBatch } = await batches.getReviews(EVALUATION, ANN);
      expect(openBatch?.items.map(({ evaluationId }) => evaluationId).toSorted()).toEqual([
        "newer",
        "other",
      ]);
    });
  });

  describe("given no results of the current version", () => {
    /** @scenario "A batch needs results to review" */
    it("refuses to start a batch", async () => {
      const { batches } = setUpBatch({ size: 0 });

      await expect(batches.startBatch(EVALUATION, ANN)).rejects.toMatchObject({
        code: "online_evaluation_review_no_results",
      });
    });
  });

  describe("given an open batch", () => {
    /** @scenario "Agreeing and correcting both review a result" */
    it("counts agreements and corrections as reviews", async () => {
      const { batches, agreeWith, correct } = setUpBatch();
      const { batchId } = await batches.startBatch(EVALUATION, ANN);

      await agreeWith(batchId, 1, 18);
      await correct(19);
      await correct(20);

      const { openBatch } = await batches.getReviews(EVALUATION, ANN);
      expect(openBatch).toMatchObject({
        reviewed: 20,
        agreed: 18,
        corrected: 2,
        people: ["Ann", "Ben"],
      });
      expect(openBatch?.items[18]?.review).toEqual({
        outcome: "corrected",
        by: "Ben",
        isOwn: false,
      });
    });

    /** @scenario "An agreement never replaces another person's correction" */
    it("keeps the correction when another person agrees", async () => {
      const { batches, agreeWith, correct } = setUpBatch();
      const { batchId } = await batches.startBatch(EVALUATION, ANN);
      await correct(1);

      await agreeWith(batchId, 1, 1);

      const { openBatch } = await batches.getReviews(EVALUATION, ANN);
      expect(openBatch).toMatchObject({ reviewed: 1, agreed: 0, corrected: 1 });
    });

    /** @scenario "A person takes their own correction back" */
    it("counts the person's agreement in place of their correction, and deletes that", async () => {
      const { batches, correct, annotations } = setUpBatch();
      const { batchId } = await batches.startBatch(EVALUATION, ANN);
      await correct(1);
      await correct(2);

      await batches.agree({ projectId: PROJECT_ID, batchId, evaluationId: "evaluation-1" }, BEN);

      const { openBatch } = await batches.getReviews(EVALUATION, BEN);
      expect(openBatch).toMatchObject({ reviewed: 2, agreed: 1, corrected: 1 });
      expect(openBatch?.items[0]?.review).toEqual({ outcome: "agreed", by: "Ben", isOwn: true });
      expect(annotations.map(({ anchorId }) => anchorId)).toEqual(["evaluation-2"]);
    });

    /** @scenario "A person takes their own correction back" */
    it("deletes a correction the person made before the batch, its example with it", async () => {
      const { batches, correct, corrections, annotations, followed } = setUpBatch();
      const { annotationId } = await correct(1);
      const { batchId } = await batches.startBatch(EVALUATION, ANN);
      const result = { projectId: PROJECT_ID, evaluationId: "evaluation-1" };
      expect(await corrections.getResult(result, BEN)).toMatchObject({
        correction: { annotationId },
      });

      await batches.agree({ ...result, batchId }, BEN);

      const { openBatch } = await batches.getReviews(EVALUATION, BEN);
      expect(openBatch).toMatchObject({ reviewed: 1, agreed: 1, corrected: 0 });
      expect(annotations).toEqual([]);
      expect(followed).toMatchObject([{ annotationId, correction: null }]);
    });

    /** @scenario "An agreement never replaces another person's correction" */
    it("counts the other person's correction when one of two people who corrected agrees", async () => {
      const { batches, correct, annotations } = setUpBatch();
      const { batchId } = await batches.startBatch(EVALUATION, ANN);
      await correct(1, ANN);
      await correct(1, BEN);

      await batches.agree({ projectId: PROJECT_ID, batchId, evaluationId: "evaluation-1" }, BEN);

      const { openBatch } = await batches.getReviews(EVALUATION, BEN);
      expect(openBatch).toMatchObject({ reviewed: 1, agreed: 0, corrected: 1, people: ["Ann"] });
      expect(openBatch?.items[0]?.review).toMatchObject({ outcome: "corrected", by: "Ann" });
      expect(annotations.map(({ userId }) => userId)).toEqual([ANN.id]);
    });

    /** @scenario "A batch finishes once enough of it is reviewed" */
    it("refuses at 19 reviewed and finishes at 20", async () => {
      const { batches, agreeWith } = setUpBatch();
      const { batchId } = await batches.startBatch(EVALUATION, ANN);
      const batch = { projectId: PROJECT_ID, batchId };
      await agreeWith(batchId, 1, 19);

      await expect(batches.finishBatch(batch)).rejects.toMatchObject({
        code: "online_evaluation_review_unfinished",
        meta: { required: 20, remaining: 1 },
      });
      await agreeWith(batchId, 20, 20);

      expect(await batches.finishBatch(batch)).toMatchObject({ reviewed: 20, agreed: 20 });
      await expect(batches.finishBatch(batch)).rejects.toMatchObject({
        code: "online_evaluation_review_batch_closed",
      });
    });

    /** @scenario "A review sent as the batch finishes is refused" */
    it("refuses an agreement that arrives while the batch finishes", async () => {
      const { batches, agreeWith } = setUpBatch();
      const { batchId } = await batches.startBatch(EVALUATION, ANN);
      await agreeWith(batchId, 1, 20);

      const [finished, agreed] = await Promise.allSettled([
        batches.finishBatch({ projectId: PROJECT_ID, batchId }),
        batches.agree({ projectId: PROJECT_ID, batchId, evaluationId: "evaluation-21" }, BEN),
      ]);

      expect(finished).toMatchObject({ status: "fulfilled", value: { reviewed: 20 } });
      expect(agreed).toMatchObject({
        status: "rejected",
        reason: { code: "online_evaluation_review_batch_closed" },
      });
    });

    it("finishes a batch smaller than 20 once all of it is reviewed", async () => {
      const { batches, agreeWith } = setUpBatch({ size: 3 });
      const { batchId } = await batches.startBatch(EVALUATION, ANN);
      await agreeWith(batchId, 1, 3);

      expect(await batches.finishBatch({ projectId: PROJECT_ID, batchId })).toMatchObject({
        size: 3,
        required: 3,
      });
    });

    it("refuses a result the batch does not hold and a batch of another project", async () => {
      const { batches } = setUpBatch();
      const { batchId } = await batches.startBatch(EVALUATION, ANN);
      const refused = { code: "online_evaluation_review_batch_not_found" };

      await expect(
        batches.agree({ projectId: PROJECT_ID, batchId, evaluationId: "elsewhere" }, ANN),
      ).rejects.toMatchObject(refused);
      await expect(
        batches.agree({ projectId: "other", batchId, evaluationId: "evaluation-1" }, ANN),
      ).rejects.toMatchObject(refused);
    });
  });

  describe("given a finished batch and a newer open one", () => {
    /** @scenario "The agreement number comes from the last finished batch" */
    it("lists the finished batch with 36 agreed of 40", async () => {
      const { batches, agreeWith, correct } = setUpBatch();
      const { batchId } = await batches.startBatch(EVALUATION, ANN);
      await agreeWith(batchId, 1, 36);
      for (const index of [37, 38, 39, 40]) await correct(index);
      await batches.finishBatch({ projectId: PROJECT_ID, batchId });
      const next = await batches.startBatch(EVALUATION, ANN);

      const reviews = await batches.getReviews(EVALUATION, ANN);

      expect(reviews.finishedBatches[0]).toMatchObject({ id: batchId, agreed: 36, reviewed: 40 });
      expect(reviews.openBatch).toMatchObject({ id: next.batchId, reviewed: 0 });
    });
  });
});
