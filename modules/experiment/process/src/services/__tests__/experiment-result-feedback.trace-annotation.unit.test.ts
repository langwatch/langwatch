/**
 * @see specs/experiment-result-feedback.feature
 */
import {
  type Annotation,
  AnnotationNotFoundError,
  type AnnotationReviewCreateInput,
  type AnnotationReviewUpdateInput,
} from "@langwatch/annotation-contract";
import {
  ExperimentResultFeedbackNotFoundError,
  ExperimentResultNotStoredError,
} from "@langwatch/experiment-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import {
  EXPERIMENT,
  newRunHistory,
  PROJECT,
  storeCell,
} from "../../__tests__/support/stored-cells.ts";
import type { ExperimentPeopleRepository } from "../../repositories/experiment-people.repository.ts";
import { MemoryExperimentResultFeedbackRepository } from "../../repositories/memory/memory.experiment-result-feedback.repository.ts";
import type { StoredResultCell } from "../../rules/experiment-result-feedback-key.rules.ts";
import {
  ExperimentResultFeedbackService,
  type TraceAnnotations,
} from "../experiment-result-feedback.service.ts";
import type { ExperimentService } from "../experiment.service.ts";

const ANA = { id: "user_ana" };
const BEN = { id: "user_ben" };

const cell = (overrides: Partial<StoredResultCell> = {}): StoredResultCell => ({
  rowIndex: 0,
  targetId: "target_a",
  traceId: "trace_1",
  entry: { question: "Hi" },
  predicted: { output: "Hello" },
  ...overrides,
});

/** The annotation module as its Api answers it: one annotation per id, in a project. */
function annotationsDouble({ failing = false }: { failing?: boolean } = {}) {
  const byId = new Map<string, Annotation>();
  const state = { failing };
  const refuseIfFailing = () => {
    if (state.failing) throw new Error("annotations unavailable");
  };
  const toAnnotation = (
    input: (AnnotationReviewCreateInput | AnnotationReviewUpdateInput) & { id: string },
    createdAt: Date,
  ): Annotation => ({
    id: input.id,
    projectId: input.projectId,
    traceId: input.traceId,
    userId: input.actorId,
    email: null,
    comment: input.comment ?? "",
    isThumbsUp: input.isThumbsUp ?? null,
    scoreOptions: input.scoreOptions,
    expectedOutput: null,
    anchorKind: null,
    anchorId: null,
    anchorPath: null,
    createdAt,
    updatedAt: new Date(),
  });
  const api = createApiFixture<TraceAnnotations>({
    getById: async ({ projectId, id }) => {
      refuseIfFailing();
      const found = byId.get(id);
      if (!found || found.projectId !== projectId) throw new AnnotationNotFoundError(id);
      return found;
    },
    createReview: async (input) => {
      refuseIfFailing();
      const id = input.id ?? `annotation_${byId.size + 1}`;
      const created = toAnnotation({ ...input, id }, new Date());
      byId.set(id, created);
      return created;
    },
    updateReview: async (input) => {
      refuseIfFailing();
      const existing = byId.get(input.id);
      if (!existing) throw new AnnotationNotFoundError(input.id);
      const updated = toAnnotation(input, existing.createdAt);
      byId.set(input.id, updated);
      return updated;
    },
    deleteReview: async ({ projectId, annotationId }) => {
      refuseIfFailing();
      const existing = byId.get(annotationId);
      if (!existing || existing.projectId !== projectId) {
        throw new AnnotationNotFoundError(annotationId);
      }
      byId.delete(annotationId);
      return existing;
    },
  });
  return {
    api,
    all: () => [...byId.values()],
    fail: (isFailing: boolean) => {
      state.failing = isFailing;
    },
  };
}

async function build({
  cells,
  annotations,
}: {
  cells: StoredResultCell[];
  annotations: TraceAnnotations;
}) {
  const rows = newRunHistory();
  for (const item of cells) await storeCell({ rows, runId: "run_1", cell: item, at: 1 });
  const feedback = MemoryExperimentResultFeedbackRepository.create();
  let next = 0;
  const service = ExperimentResultFeedbackService.create({
    feedback,
    runs: rows,
    experiments: createApiFixture<ExperimentService>({ getById: async () => ({}) as never }),
    people: createApiFixture<ExperimentPeopleRepository>({
      namesOf: async (ids) => ids.map((id) => ({ id, name: null })),
    }),
    traceAnnotations: annotations,
    newId: () => `feedback_${++next}`,
  });
  return { service, feedback, rows };
}

const rate = (
  service: ExperimentResultFeedbackService,
  by: { id: string },
  overrides: Partial<Parameters<ExperimentResultFeedbackService["set"]>[0]> = {},
) =>
  service.set(
    {
      projectId: PROJECT,
      experimentId: EXPERIMENT,
      runId: "run_1",
      rowIndex: 0,
      targetId: "target_a",
      traceId: "trace_1",
      verdict: "down",
      ...overrides,
    },
    by,
  );

describe("ExperimentResultFeedbackService on the trace's annotations", () => {
  /** @scenario "A rating on a traced output is also an annotation on its trace" */
  it("keeps the thumb and comment as the person's annotation of the trace", async () => {
    const annotations = annotationsDouble();
    const { service } = await build({ cells: [cell()], annotations: annotations.api });

    const saved = await rate(service, ANA, { comment: "Too curt" });

    expect(annotations.all()).toEqual([
      expect.objectContaining({
        id: saved.id,
        projectId: PROJECT,
        traceId: "trace_1",
        userId: ANA.id,
        isThumbsUp: false,
        comment: "Too curt",
      }),
    ]);
  });

  /** @scenario "Changing a rating changes the same annotation" */
  it("rewrites the one annotation when the thumb flips, and keeps its scores", async () => {
    const annotations = annotationsDouble();
    const { service } = await build({ cells: [cell()], annotations: annotations.api });
    const first = await rate(service, ANA, { comment: "Too curt" });
    await annotations.api.updateReview({
      id: first.id,
      projectId: PROJECT,
      traceId: "trace_1",
      actorId: ANA.id,
      comment: "Too curt",
      isThumbsUp: false,
      scoreOptions: { tone: { value: "flat" } },
    });

    await rate(service, ANA, { verdict: "up" });

    expect(annotations.all()).toEqual([
      expect.objectContaining({
        id: first.id,
        isThumbsUp: true,
        comment: "Too curt",
        scoreOptions: { tone: { value: "flat" } },
      }),
    ]);
  });

  /** @scenario "Flipping the thumb keeps a comment edited in the annotation drawer" */
  it("keeps the drawer comment when the flip sends none", async () => {
    const annotations = annotationsDouble();
    const { service } = await build({ cells: [cell()], annotations: annotations.api });
    const first = await rate(service, ANA, { comment: "Too curt" });
    await annotations.api.updateReview({
      id: first.id,
      projectId: PROJECT,
      traceId: "trace_1",
      actorId: ANA.id,
      comment: "Too curt, and it skipped the greeting",
      isThumbsUp: false,
      scoreOptions: {},
    });

    await rate(service, ANA, { verdict: "up" });

    expect(annotations.all()).toEqual([
      expect.objectContaining({
        id: first.id,
        isThumbsUp: true,
        comment: "Too curt, and it skipped the greeting",
      }),
    ]);
  });

  /** @scenario "Flipping the thumb keeps a comment edited in the annotation drawer" */
  it("writes the comment a later rating sends over the drawer comment", async () => {
    const annotations = annotationsDouble();
    const { service } = await build({ cells: [cell()], annotations: annotations.api });
    const first = await rate(service, ANA, { comment: "Too curt" });
    await annotations.api.updateReview({
      id: first.id,
      projectId: PROJECT,
      traceId: "trace_1",
      actorId: ANA.id,
      comment: "Edited in the drawer",
      isThumbsUp: false,
      scoreOptions: {},
    });

    await rate(service, ANA, { verdict: "up", comment: "Fine now" });

    expect(annotations.all()).toEqual([
      expect.objectContaining({ id: first.id, isThumbsUp: true, comment: "Fine now" }),
    ]);
  });

  /** @scenario "Two people rating one traced output leave one annotation each" */
  it("gives each person their own annotation", async () => {
    const annotations = annotationsDouble();
    const { service } = await build({ cells: [cell()], annotations: annotations.api });

    await rate(service, ANA, { verdict: "up" });
    await rate(service, BEN, { verdict: "down" });

    expect(annotations.all().map((a) => [a.userId, a.isThumbsUp])).toEqual([
      [ANA.id, true],
      [BEN.id, false],
    ]);
  });

  /** @scenario "Clearing a rating removes its annotation from the trace" */
  it("deletes the annotation with the verdict", async () => {
    const annotations = annotationsDouble();
    const { service, feedback } = await build({ cells: [cell()], annotations: annotations.api });
    const saved = await rate(service, ANA);

    await service.remove({ projectId: PROJECT, experimentId: EXPERIMENT, id: saved.id }, ANA);

    expect(feedback.findEvery()).toEqual([]);
    expect(annotations.all()).toEqual([]);
  });

  /** @scenario "Clearing a rating removes its annotation from the trace" */
  it("still clears the verdict when its annotation was already deleted", async () => {
    const annotations = annotationsDouble();
    const { service, feedback } = await build({ cells: [cell()], annotations: annotations.api });
    const saved = await rate(service, ANA);
    await annotations.api.deleteReview({ projectId: PROJECT, annotationId: saved.id });

    await service.remove({ projectId: PROJECT, experimentId: EXPERIMENT, id: saved.id }, ANA);

    expect(feedback.findEvery()).toEqual([]);
  });

  /** @scenario "Clearing a rating keeps the scores its annotation gained" */
  it("takes only the thumb off an annotation that also holds scores", async () => {
    const annotations = annotationsDouble();
    const { service, feedback } = await build({ cells: [cell()], annotations: annotations.api });
    const saved = await rate(service, ANA, { comment: "Too curt" });
    await annotations.api.updateReview({
      id: saved.id,
      projectId: PROJECT,
      traceId: "trace_1",
      actorId: ANA.id,
      comment: "Too curt",
      isThumbsUp: false,
      scoreOptions: { tone: { value: "flat" } },
    });

    await service.remove({ projectId: PROJECT, experimentId: EXPERIMENT, id: saved.id }, ANA);

    expect(feedback.findEvery()).toEqual([]);
    expect(annotations.all()).toEqual([
      expect.objectContaining({
        id: saved.id,
        isThumbsUp: null,
        comment: "Too curt",
        scoreOptions: { tone: { value: "flat" } },
      }),
    ]);
  });

  /** @scenario "Clearing a rating whose annotation could not be removed can be asked again" */
  it("refuses the clearing and keeps the verdict until the annotation goes too", async () => {
    const annotations = annotationsDouble();
    const { service, feedback } = await build({ cells: [cell()], annotations: annotations.api });
    const saved = await rate(service, ANA);
    annotations.fail(true);

    await expect(
      service.remove({ projectId: PROJECT, experimentId: EXPERIMENT, id: saved.id }, ANA),
    ).rejects.toThrow("annotations unavailable");
    expect(feedback.findEvery()).toHaveLength(1);

    annotations.fail(false);
    await service.remove({ projectId: PROJECT, experimentId: EXPERIMENT, id: saved.id }, ANA);

    expect(feedback.findEvery()).toEqual([]);
    expect(annotations.all()).toEqual([]);
  });

  /** @scenario "Clearing a rating names the experiment it was given in" */
  it("leaves the annotation when the clearing names another experiment", async () => {
    const annotations = annotationsDouble();
    const { service, feedback } = await build({ cells: [cell()], annotations: annotations.api });
    const saved = await rate(service, ANA);

    await expect(
      service.remove({ projectId: PROJECT, experimentId: "experiment_other", id: saved.id }, ANA),
    ).rejects.toBeInstanceOf(ExperimentResultFeedbackNotFoundError);
    expect(feedback.findEvery()).toHaveLength(1);
    expect(annotations.all()).toEqual([expect.objectContaining({ id: saved.id })]);
  });

  /** @scenario "A rating on an output without a trace adds no annotation" */
  it("stores the verdict and writes no annotation", async () => {
    const annotations = annotationsDouble();
    const { service, feedback } = await build({
      cells: [cell({ traceId: undefined })],
      annotations: annotations.api,
    });

    await rate(service, ANA, { traceId: null, verdict: "up" });

    expect(feedback.findEvery()).toHaveLength(1);
    expect(annotations.all()).toEqual([]);
  });

  /** @scenario "A failed annotation write never refuses the rating" */
  it("keeps the verdict when the annotation module fails", async () => {
    const annotations = annotationsDouble({ failing: true });
    const { service, feedback } = await build({ cells: [cell()], annotations: annotations.api });

    const saved = await rate(service, ANA, { verdict: "up" });

    expect(saved.verdict).toBe("up");
    expect(feedback.findEvery()).toHaveLength(1);
  });

  /** @scenario "A verdict written while its trace is erased does not survive the erasure" */
  it("takes back the verdict and its annotation when the erasure ends while the annotation is written", async () => {
    const annotations = annotationsDouble();
    let erase = async () => {};
    const { service, feedback, rows } = await build({
      cells: [cell()],
      annotations: createApiFixture<TraceAnnotations>({
        getById: (input) => annotations.api.getById(input),
        updateReview: (input) => annotations.api.updateReview(input),
        deleteReview: (input) => annotations.api.deleteReview(input),
        createReview: async (input) => {
          const created = await annotations.api.createReview(input);
          await erase();
          return created;
        },
      }),
    });
    erase = () => rows.eraseTraces({ tenantId: PROJECT, traceIds: ["trace_1"] });

    await expect(rate(service, ANA, { comment: "Too curt" })).rejects.toBeInstanceOf(
      ExperimentResultNotStoredError,
    );
    expect(feedback.findEvery()).toHaveLength(0);
    expect(annotations.all()).toEqual([]);
  });

  /** @scenario "Clearing a rating removes its annotation from the trace" */
  it("leaves the annotation of a verdict someone else gave", async () => {
    const annotations = annotationsDouble();
    const { service } = await build({ cells: [cell()], annotations: annotations.api });
    const saved = await rate(service, ANA);

    await expect(
      service.remove({ projectId: PROJECT, experimentId: EXPERIMENT, id: saved.id }, BEN),
    ).rejects.toBeInstanceOf(ExperimentResultFeedbackNotFoundError);
    expect(annotations.all()).toHaveLength(1);
  });
});
