/**
 * @vitest-environment node
 * @see modules/annotation/specs/annotation-evaluation-corrections.feature
 */
import {
  annotationRestResponseSchema,
  describeAnnotationAnchor,
  readableAnnotationAnchor,
} from "@langwatch/annotation-contract";
import { describe, expect, it } from "vitest";
import { ZodError } from "zod";

import { createAnnotationTestApp, createAnnotationTestTraces } from "./annotation.fixture.ts";

const scope = { projectId: "project-1", traceId: "trace-1" };
const ACTOR = "user-ada";
const onResult = { anchorKind: "evaluation", anchorId: "evaluation-1" } as const;

function testApp() {
  const traces = createAnnotationTestTraces();
  traces.findExistingTraceIds = async ({ traceIds }) => [...traceIds];
  return createAnnotationTestApp({ dependencies: { traces } });
}

function correct(app: ReturnType<typeof testApp>) {
  return app.createReview({
    ...scope,
    ...onResult,
    actorId: ACTOR,
    comment: "It mocks the customer",
    scoreOptions: {},
    correction: { passed: false },
  });
}

describe("Feature: A person corrects an evaluation result with an annotation", () => {
  describe("when a person comments on an evaluation result", () => {
    /** @scenario A comment can name an evaluation result */
    it("keeps the evaluation id as the anchor and reads as the result", async () => {
      const created = await testApp().createReview({
        ...scope,
        ...onResult,
        actorId: ACTOR,
        comment: "Looks off",
        scoreOptions: {},
      });

      const anchor = readableAnnotationAnchor(created);
      expect(anchor).toEqual({ ...onResult, anchorPath: null });
      expect(describeAnnotationAnchor({ anchor, traceId: scope.traceId })).toBe(
        "Evaluation result",
      );
    });
  });

  describe("when a person says a passed result should have failed", () => {
    /** @scenario A correction says what the result should have been */
    it("keeps the correction and the note, and lists both", async () => {
      const app = testApp();
      await correct(app);

      const listed = await app.list({
        projectId: scope.projectId,
        traceIds: [scope.traceId],
        anchor: "all",
      });
      expect(listed).toMatchObject([
        { ...onResult, correction: { passed: false }, comment: "It mocks the customer" },
      ]);
    });
  });

  describe("when a comment on a span or on the trace carries a correction", () => {
    /** @scenario A correction belongs to an evaluation result alone */
    it("refuses it, naming the correction", async () => {
      const base = { ...scope, actorId: ACTOR, scoreOptions: {}, correction: { passed: true } };
      const anchors = [{}, { anchorKind: "span", anchorId: "span-1" } as const];

      for (const anchor of anchors) {
        const refused = await testApp()
          .createReview({ ...base, ...anchor })
          .catch((error: unknown) => error);
        expect((refused as ZodError).issues.map(({ path }) => path)).toEqual([["correction"]]);
      }
    });
  });

  describe("when a stored comment on a span is edited to carry a correction", () => {
    /** @scenario A correction belongs to an evaluation result alone */
    it("refuses it and leaves the comment as it was", async () => {
      const app = testApp();
      const base = { ...scope, actorId: ACTOR, scoreOptions: {} };
      const { id } = await app.createReview({ ...base, anchorKind: "span", anchorId: "span-1" });

      const refused = await app
        .updateReview({ ...base, id, comment: "Wrong", correction: { passed: true } })
        .catch((error: unknown) => error);

      expect((refused as ZodError).issues.map(({ path }) => path)).toEqual([["correction"]]);
      expect(await app.getById({ id, projectId: scope.projectId })).toMatchObject({
        comment: "",
        correction: null,
      });
      await expect(app.updateReview({ ...base, id, correction: null })).resolves.toBeDefined();
    });
  });

  describe("when a correction names no answer", () => {
    /** @scenario A correction names at least one answer */
    it("refuses it", async () => {
      const refused = testApp().createReview({
        ...scope,
        ...onResult,
        actorId: ACTOR,
        scoreOptions: {},
        correction: {},
      });
      await expect(refused).rejects.toBeInstanceOf(ZodError);
    });
  });

  describe("when a corrected comment is edited without naming its correction", () => {
    /** @scenario Editing a comment without naming its correction keeps the correction */
    it("leaves the correction as it was", async () => {
      const app = testApp();
      const created = await correct(app);
      const edited = await app.updateReview({
        ...scope,
        id: created.id,
        actorId: ACTOR,
        comment: "Sarcastic",
        scoreOptions: {},
      });

      expect(edited).toMatchObject({ comment: "Sarcastic", correction: { passed: false } });
    });
  });

  describe("when the public API answers a correcting annotation", () => {
    /** @scenario The public annotation shape stays as documented */
    it("documents no correction and still carries it", async () => {
      const data = await correct(testApp());

      expect(annotationRestResponseSchema.shape.data.shape).not.toHaveProperty("correction");
      expect(annotationRestResponseSchema.parse({ data }).data).toMatchObject({
        correction: { passed: false },
      });
    });
  });
});
