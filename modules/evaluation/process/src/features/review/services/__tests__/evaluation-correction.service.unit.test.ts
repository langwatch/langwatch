/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-review.feature
 */
import { AnnotationCorrectionExistsError } from "@langwatch/annotation-contract";
import { describe, expect, it, vi } from "vitest";

import {
  ANN,
  BEN,
  PROJECT_ID,
  judgeEvaluator,
  MONITOR_ID,
  runOf,
  setUpReviews,
} from "./evaluation-review.fixture.ts";

const RESULT = { projectId: PROJECT_ID, evaluationId: "evaluation-1" };
const categoryJudge = (names: string[]) =>
  judgeEvaluator({
    engine: { kind: "llm_judge", resultType: "category" },
    config: {
      evaluatorType: "langevals/llm_category",
      settings: { categories: names.map((name) => ({ name, description: "" })) },
    },
  });

const SHOULD_FAIL = { ...RESULT, correction: { passed: false }, note: "It mocks the customer" };

describe("Feature: People correct what an online evaluation answered", () => {
  describe("given a result that passed", () => {
    /** @scenario "A person corrects a result" */
    it("keeps the correction as an annotation on that result", async () => {
      const { corrections, annotations } = setUpReviews();

      const { annotationId } = await corrections.correct(SHOULD_FAIL, ANN);

      expect(annotations).toEqual([
        expect.objectContaining({
          id: annotationId,
          traceId: "trace-1",
          anchorKind: "evaluation",
          anchorId: "evaluation-1",
          correction: { passed: false },
          comment: "It mocks the customer",
          userId: ANN.id,
        }),
      ]);
    });

    /** @scenario "Correcting the same result again changes the correction" */
    it("changes the person's own annotation and leaves another person's alone", async () => {
      const { corrections, annotations } = setUpReviews();
      const first = await corrections.correct(SHOULD_FAIL, ANN);
      await corrections.correct({ ...SHOULD_FAIL, note: "Too curt" }, BEN);

      const again = await corrections.correct({ ...SHOULD_FAIL, note: "It is rude" }, ANN);

      expect(again).toEqual(first);
      expect(annotations.map(({ userId, comment }) => [userId, comment])).toEqual([
        [ANN.id, "It is rude"],
        [BEN.id, "Too curt"],
      ]);
      expect(await corrections.getResult(RESULT, ANN)).toMatchObject({
        correction: { ...first, correction: { passed: false }, note: "It is rude" },
      });
    });

    /** @scenario "A correction that agrees with the result is refused" */
    it("refuses the answer it already gave", async () => {
      const { corrections, annotations } = setUpReviews();

      await expect(
        corrections.correct({ ...SHOULD_FAIL, correction: { passed: true } }, ANN),
      ).rejects.toMatchObject({
        code: "validation_error",
        meta: { fieldErrors: { correction: ["The result already answered true."] } },
      });
      expect(annotations).toEqual([]);
    });

    it("refuses a correction of a part of the answer the result does not have", async () => {
      const { corrections } = setUpReviews();

      await expect(
        corrections.correct({ ...SHOULD_FAIL, correction: { score: 0.2 } }, ANN),
      ).rejects.toMatchObject({ code: "validation_error" });
    });
  });

  describe("given a result of a judge that scores and names no range", () => {
    const scored = () =>
      setUpReviews({
        runs: [runOf({ passed: null, score: 0.4 })],
        evaluator: judgeEvaluator({
          engine: { kind: "llm_judge", resultType: "score" },
          config: { evaluatorType: "langevals/llm_score", settings: { prompt: "Rate it" } },
        }),
      });

    /** @scenario "A score outside the judge's range is refused" */
    it("refuses a score outside 0 to 1, naming the range, and takes one inside it", async () => {
      const { corrections, annotations } = scored();

      expect(await corrections.getResult(RESULT, ANN)).toMatchObject({
        kind: "score",
        range: { min: 0, max: 1 },
      });
      await expect(
        corrections.correct({ ...SHOULD_FAIL, correction: { score: 50 } }, ANN),
      ).rejects.toMatchObject({
        code: "validation_error",
        meta: { fieldErrors: { correction: ["The judge scores from 0 to 1."] } },
      });
      expect(annotations).toEqual([]);
      await corrections.correct({ ...SHOULD_FAIL, correction: { score: 1 } }, ANN);
    });
  });

  describe("given a result of a category judge", () => {
    it("takes the judge's other labels alone", async () => {
      const { corrections } = setUpReviews({
        runs: [runOf({ passed: null, label: "calm" })],
        evaluator: categoryJudge(["calm", "angry"]),
      });

      expect(await corrections.getResult(RESULT, ANN)).toMatchObject({
        kind: "category",
        labels: ["calm", "angry"],
      });
      await expect(
        corrections.correct({ ...SHOULD_FAIL, correction: { label: "sad" } }, ANN),
      ).rejects.toMatchObject({ code: "validation_error" });
      await corrections.correct({ ...SHOULD_FAIL, correction: { label: "angry" } }, ANN);
    });

    /** @scenario "A category result is corrected to a label its own version could give" */
    it("takes the labels of the version that judged it, not of the one that runs now", async () => {
      const { corrections } = setUpReviews({
        runs: [runOf({ passed: null, label: "calm", evaluatorVersion: 2 })],
        evaluator: categoryJudge(["calm", "furious"]),
        versions: { 2: categoryJudge(["calm", "angry"]) },
      });

      expect(await corrections.getResult(RESULT, ANN)).toMatchObject({ labels: ["calm", "angry"] });
      await expect(
        corrections.correct({ ...SHOULD_FAIL, correction: { label: "furious" } }, ANN),
      ).rejects.toMatchObject({ code: "validation_error" });
      await corrections.correct({ ...SHOULD_FAIL, correction: { label: "angry" } }, ANN);
    });

    it("takes the labels it runs with when the version that judged is gone", async () => {
      const { corrections } = setUpReviews({
        runs: [runOf({ passed: null, label: "calm", evaluatorVersion: 1 })],
        evaluator: categoryJudge(["calm", "angry"]),
      });

      expect(await corrections.getResult(RESULT, ANN)).toMatchObject({ labels: ["calm", "angry"] });
    });
  });

  describe("given results without an answer on a trace", () => {
    /** @scenario "A result with no answer cannot be corrected" */
    it.each([
      ["failed to judge", { status: "error" as const, passed: null }],
      ["was skipped", { status: "skipped" as const, passed: null }],
      ["belongs to no trace", { traceId: null }],
    ])("refuses a result that %s", async (_, run) => {
      const { corrections } = setUpReviews({ runs: [runOf(run)] });

      await expect(corrections.correct(SHOULD_FAIL, ANN)).rejects.toMatchObject({
        code: "evaluation_not_correctable",
      });
      expect(await corrections.getResult(RESULT, ANN)).toMatchObject({ kind: null });
    });
  });

  describe("given online evaluations are off", () => {
    /** @scenario "Nothing is corrected or reviewed while online evaluations are off" */
    it("refuses a correction and a review batch", async () => {
      const { corrections, batches, annotations } = setUpReviews({ editorOn: false });
      const refused = { code: "online_evaluations_editor_not_enabled" };

      await expect(corrections.correct(SHOULD_FAIL, ANN)).rejects.toMatchObject(refused);
      await expect(
        batches.startBatch({ projectId: PROJECT_ID, monitorId: "monitor-review" }, ANN),
      ).rejects.toMatchObject(refused);
      expect(annotations).toEqual([]);
    });
  });

  describe("given a corrected result", () => {
    /** @scenario "A correction becomes an example with the text that was judged" */
    it("copies the judged text, the answer and the note onto the judge", async () => {
      const { corrections, held } = setUpReviews();
      const { annotationId } = await corrections.correct(SHOULD_FAIL, ANN);

      const answer = await corrections.addExample({ projectId: PROJECT_ID, annotationId }, ANN);

      expect(held).toEqual([
        {
          annotationId,
          variables: { output: "Try looking harder.", contexts: '["Our policy"]' },
          expected: { passed: false },
          note: "It mocks the customer",
        },
      ]);
      expect(answer).toEqual({ count: 1, max: 8, version: 4, heldOnLabel: null });
    });

    /** @scenario "Text the person may not read makes no example" */
    it("refuses the example of a person who may not read the text", async () => {
      const { corrections, held } = setUpReviews({ readsContent: false });
      const { annotationId } = await corrections.correct(SHOULD_FAIL, ANN);

      await expect(
        corrections.addExample({ projectId: PROJECT_ID, annotationId }, ANN),
      ).rejects.toMatchObject({ code: "evaluation_example_text_unreadable" });
      expect(held).toEqual([]);
      expect(await corrections.getResult(RESULT, ANN)).toMatchObject({ reasoning: null });
    });

    /** @scenario "A person who may not see tool calls reads no judged text" */
    it("gives no reasoning and makes no example where only tool calls are hidden", async () => {
      const { corrections, held } = setUpReviews({ readsTools: false });
      const { annotationId } = await corrections.correct(SHOULD_FAIL, ANN);

      expect(await corrections.getResult(RESULT, ANN)).toMatchObject({ reasoning: null });
      await expect(
        corrections.addExample({ projectId: PROJECT_ID, annotationId }, ANN),
      ).rejects.toMatchObject({ code: "evaluation_example_text_unreadable" });
      expect(held).toEqual([]);
    });

    /** @scenario "Only a correction of a result makes an example" */
    it.each([
      { what: "a comment on a span", anchorKind: "span" as const, correction: null },
      { what: "a comment that corrects nothing", anchorKind: "evaluation" as const },
    ])("refuses $what as an example", async ({ anchorKind }) => {
      const { corrections, annotationApi, held } = setUpReviews();
      const comment = await annotationApi.createReview({
        projectId: PROJECT_ID,
        traceId: "trace-1",
        actorId: ANN.id,
        comment: "Curt",
        scoreOptions: {},
        anchorKind,
        anchorId: "evaluation-1",
      });

      await expect(
        corrections.addExample({ projectId: PROJECT_ID, annotationId: comment.id }, ANN),
      ).rejects.toMatchObject({ code: "evaluation_not_correctable" });
      expect(held).toEqual([]);
    });

    /** @scenario "A person takes an example off the judge" */
    it("removes the example and says how many the judge holds", async () => {
      const { corrections, held } = setUpReviews();
      const { annotationId } = await corrections.correct(SHOULD_FAIL, ANN);
      await corrections.addExample({ projectId: PROJECT_ID, annotationId }, ANN);

      const left = await corrections.removeExample(
        { projectId: PROJECT_ID, monitorId: MONITOR_ID, annotationId },
        ANN,
      );

      expect(left).toEqual({ count: 0, max: 8, version: 5, heldOnLabel: null });
      expect(held).toEqual([]);
    });

    it("refuses to remove an example of an online evaluation without a judge", async () => {
      const { corrections } = setUpReviews({ evaluator: null });

      await expect(
        corrections.removeExample(
          { projectId: PROJECT_ID, monitorId: MONITOR_ID, annotationId: "annotation-1" },
          ANN,
        ),
      ).rejects.toMatchObject({ code: "evaluator_examples_unavailable" });
    });

    /** @scenario "An online evaluation held on a label does not read the new example yet" */
    it("names the label that keeps the online evaluation on an older version", async () => {
      const { corrections } = setUpReviews({ label: "production", runningVersion: 3 });
      const { annotationId } = await corrections.correct(SHOULD_FAIL, ANN);

      expect(await corrections.addExample({ projectId: PROJECT_ID, annotationId }, ANN)).toEqual({
        count: 1,
        max: 8,
        version: 4,
        heldOnLabel: "production",
      });
    });
  });

  describe("given a correction a judge may hold an example of", () => {
    const caller = { type: "system" };
    const corrected = async (setup: Parameters<typeof setUpReviews>[0] = {}) => {
      const set = setUpReviews(setup);
      const { annotationId } = await set.corrections.correct(SHOULD_FAIL, ANN);
      return { ...set, annotationId, follows: { projectId: PROJECT_ID, annotationId } };
    };

    /** @scenario "Correcting the same result again changes the correction" */
    it("follows the winning annotation when another tab creates it during the save", async () => {
      const { corrections, annotations, annotationApi, followed } = setUpReviews();
      const create = annotationApi.createReview;
      vi.spyOn(annotationApi, "createReview").mockImplementationOnce(async (input) => {
        await create({ ...input, comment: "From the other tab" });
        throw new AnnotationCorrectionExistsError();
      });

      const { annotationId } = await corrections.correct(SHOULD_FAIL, ANN);

      expect(annotations).toMatchObject([{ id: annotationId, comment: SHOULD_FAIL.note }]);
      expect(followed).toEqual([
        {
          annotationId,
          correction: { expected: SHOULD_FAIL.correction, note: SHOULD_FAIL.note },
          caller,
        },
      ]);
    });

    /** @scenario "An example follows the correction it was made from" */
    it("gives the judges the changed answer and note before the change is answered", async () => {
      const { corrections, annotationId, followed } = await corrected();
      expect(followed).toEqual([]);

      await corrections.correct({ ...SHOULD_FAIL, note: "It is rude" }, ANN);

      const correction = { expected: { passed: false }, note: "It is rude" };
      expect(followed).toEqual([{ annotationId, correction, caller }]);
    });

    /** @scenario "An example follows the correction it was made from" */
    it("keeps the changed correction when its example cannot follow at once", async () => {
      const { corrections, annotations } = await corrected({ followFails: true });

      await corrections.correct({ ...SHOULD_FAIL, note: "It is rude" }, ANN);

      expect(annotations).toMatchObject([{ comment: "It is rude" }]);
    });

    /** @scenario "An example follows the correction it was made from" */
    it.each(["deleted", "cleared"])("takes the example off once it is %s", async (how) => {
      const { examples, annotations, annotationId, follows, followed } = await corrected();
      const [kept] = annotations;
      if (how === "deleted") annotations.splice(0);
      else if (kept) kept.correction = null;

      await examples.follow(follows);

      expect(followed).toEqual([{ annotationId, correction: null, caller }]);
    });

    /** @scenario "An example follows the correction it was made from" */
    it("follows it without the result it corrected", async () => {
      const runs = [runOf()];
      const { examples, annotationId, follows, followed } = await corrected({ runs });
      runs.splice(0);

      await examples.follow(follows);

      expect(followed).toMatchObject([
        { annotationId, correction: { expected: { passed: false } } },
      ]);
    });
  });

  describe("given an online evaluation held on a label, and an example on the latest version", () => {
    /** @scenario "The Review tab lists the examples a person can change" */
    it("lists the latest version's example and names the version that runs", async () => {
      const example = {
        annotationId: "a",
        variables: { output: "Try looking harder." },
        expected: { passed: false },
        note: "",
      };
      const engine = { kind: "llm_judge", resultType: "pass_fail", examples: [example] };
      const { batches, corrections } = setUpReviews({
        label: "production",
        runningVersion: 3,
        latest: { ...judgeEvaluator({ engine }), version: 4 },
      });

      const reviews = await batches.getReviews(
        { projectId: PROJECT_ID, monitorId: MONITOR_ID },
        ANN,
      );

      expect(reviews).toMatchObject({
        examples: [example],
        examplesVersion: 4,
        runningVersion: 3,
        heldOnLabel: "production",
      });
      expect(await corrections.getResult(RESULT, ANN)).toMatchObject({
        example: { kind: "available", held: 1, max: 8 },
      });
    });
  });

  describe("given a judge with every example it can hold", () => {
    it("says there is no room for another", async () => {
      const examples = Array.from({ length: 8 }, (_, index) => ({
        annotationId: `annotation-${index}`,
        variables: { output: "Try looking harder." },
        expected: { passed: false },
        note: "",
      }));
      const { corrections, batches } = setUpReviews({
        evaluator: judgeEvaluator({
          engine: { kind: "llm_judge", resultType: "pass_fail", examples },
        }),
      });

      expect(await corrections.getResult(RESULT, ANN)).toMatchObject({
        example: { kind: "full", max: 8 },
      });
      const evaluation = { projectId: PROJECT_ID, monitorId: MONITOR_ID };
      expect(await batches.getReviews(evaluation, ANN)).toMatchObject({
        learns: true,
        maxExamples: 8,
        examples,
      });
    });

    /** @scenario "A person who may not see tool calls reads no judged text" */
    it.each([{ readsContent: false }, { readsTools: false }])(
      "lists the examples without their text for a person who may not read it (%o)",
      async (reads) => {
        const example = { annotationId: "a", variables: { output: "Secret" }, note: "" };
        const { batches } = setUpReviews({
          ...reads,
          evaluator: judgeEvaluator({
            engine: {
              kind: "llm_judge",
              resultType: "pass_fail",
              examples: [{ ...example, expected: { passed: false } }],
            },
          }),
        });

        const { examples } = await batches.getReviews(
          { projectId: PROJECT_ID, monitorId: MONITOR_ID },
          ANN,
        );
        expect(examples).toEqual([{ ...example, variables: {}, expected: { passed: false } }]);
      },
    );
  });

  describe("given results of a judge, a code evaluator and no online evaluation", () => {
    /** @scenario "A result says whether its judge can learn from it" */
    it("offers the example on the judge's result alone, and corrects all three", async () => {
      const judge = setUpReviews();
      const code = setUpReviews({
        evaluator: judgeEvaluator({
          type: "workflow",
          config: {},
          engine: { kind: "code", source: "workflow" },
        }),
      });
      const experiment = setUpReviews({ runs: [runOf({ evaluatorId: "from-an-experiment" })] });

      const [ofJudge, ofCode, ofExperiment] = await Promise.all(
        [judge, code, experiment].map(({ corrections }) => corrections.getResult(RESULT, ANN)),
      );

      expect(ofJudge).toMatchObject({
        kind: "pass_fail",
        example: { kind: "available", held: 0, max: 8 },
      });
      expect(ofCode).toMatchObject({ kind: "pass_fail", example: { kind: "unavailable" } });
      expect(ofExperiment).toMatchObject({ kind: "pass_fail", example: { kind: "unavailable" } });
    });
  });
});
