import {
  AnnotationNotFoundError,
  annotationApiScoreOptionsSchema,
  type AnnotationApi,
} from "@langwatch/annotation-contract";
import {
  RESULT_FEEDBACK_CATEGORY_SUGGESTION_LIMIT,
  ExperimentResultChangedError,
  ExperimentResultFeedbackNotFoundError,
  ExperimentResultNotStoredError,
  type ListResultFeedbackInput,
  type RemoveResultFeedbackInput,
  type ResultFeedbackEntry,
  type ResultFeedbackList,
  type RunFeedbackResponse,
  type SetResultFeedbackInput,
} from "@langwatch/experiment-contract";
import { createLogger } from "@langwatch/observability";

import type { ExperimentPeopleRepository } from "../repositories/experiment-people.repository.ts";
import type {
  ExperimentResultFeedbackRepository,
  ResultFeedbackRow,
} from "../repositories/experiment-result-feedback.repository.ts";
import type { ExperimentRunRepository } from "../repositories/experiment-run.repository.ts";
import {
  getResultKey,
  getTraceId,
  hasOutput,
  matchFeedback,
  type StoredResultCell,
} from "../rules/experiment-result-feedback-key.rules.ts";
import type { ExperimentService } from "./experiment.service.ts";

const logger = createLogger("langwatch:experiment:result-feedback");

/** How many of an experiment's verdicts one read looks at, newest first. */
export const RESULT_FEEDBACK_READ_LIMIT = 5000;

export type ExperimentResultFeedbackServiceOptions = Readonly<{
  feedback: ExperimentResultFeedbackRepository;
  runs: Pick<ExperimentRunRepository, "findStoredCells" | "findCellOfTrace">;
  experiments: Pick<ExperimentService, "getById" | "getBySlugOrId">;
  people: Pick<ExperimentPeopleRepository, "namesOf">;
  /** Where a verdict on a traced output is also kept as the person's annotation of the trace. */
  traceAnnotations?: TraceAnnotations;
  newId: () => string;
}>;

export type TraceAnnotations = Pick<
  AnnotationApi,
  "getById" | "createReview" | "updateReview" | "deleteReview"
>;

type Author = Readonly<{ id: string }>;

/**
 * Thumbs and comments on stored outputs. A verdict names the output it judged by a key computed
 * here from what the run stored, never from what the browser sent, and shows only while the run
 * still holds that output.
 */
export class ExperimentResultFeedbackService {
  private constructor(private readonly options: ExperimentResultFeedbackServiceOptions) {}

  static create(options: ExperimentResultFeedbackServiceOptions): ExperimentResultFeedbackService {
    return new ExperimentResultFeedbackService(options);
  }

  async set(input: SetResultFeedbackInput, by: Author): Promise<ResultFeedbackEntry> {
    const { projectId, experimentId, runId } = input;
    await this.options.experiments.getById({ projectId, id: experimentId });
    const { cell, runId: storedRunId } = await this.#storedCellOf(input);
    if (!hasOutput(cell)) {
      throw new ExperimentResultNotStoredError({ runId, rowIndex: input.rowIndex });
    }
    // No comment sent means keep the saved one; an empty one clears it.
    const comment = input.comment === undefined ? undefined : input.comment.trim() || null;
    const category = input.category === undefined ? undefined : input.category || null;
    // Looked up before the write, so a failed lookup cannot turn a saved verdict into a refusal.
    const names = await this.#namesOf([by.id]);
    const row = await this.options.feedback.upsert({
      id: this.options.newId(),
      projectId,
      experimentId,
      resultKey: getResultKey(cell),
      runId: storedRunId,
      rowIndex: cell.rowIndex,
      targetId: cell.targetId,
      traceId: getTraceId(cell) || null,
      userId: by.id,
      verdict: input.verdict,
      comment,
      category,
    });
    // An erasure of the trace may have run between the read and the write: its sweep of the
    // verdicts is not repeated for this one, so the write is taken back when the output is gone.
    if (row.traceId && !(await this.#isStillStored(input))) {
      await this.options.feedback.removeOwn({ projectId, experimentId, id: row.id, userId: by.id });
      throw new ExperimentResultNotStoredError({ runId, rowIndex: input.rowIndex });
    }
    await this.#annotateTrace({ row, by, isCommentSent: comment !== undefined });
    // An erasure that finished while the annotation was written did not see it: take both back.
    if (row.traceId && !(await this.#isStillStored(input))) {
      await this.#unannotateTrace({ projectId, id: row.id, by }).catch((error: unknown) => {
        logger.error({ error, feedbackId: row.id }, "Failed to take a rating off an erased trace");
      });
      await this.options.feedback.removeOwn({ projectId, experimentId, id: row.id, userId: by.id });
      throw new ExperimentResultNotStoredError({ runId, rowIndex: input.rowIndex });
    }
    return entryOf({ row, names, isStoredInRun: true });
  }

  async remove(input: RemoveResultFeedbackInput, by: Author): Promise<void> {
    const { projectId, experimentId, id } = input;
    await this.options.experiments.getById({ projectId, id: experimentId });
    const own = { projectId, experimentId, id, userId: by.id };
    // Checked before the trace is touched: only the caller's verdict in this experiment counts.
    if (!(await this.options.feedback.hasOwn(own))) {
      throw new ExperimentResultFeedbackNotFoundError(id);
    }
    // Taken off the trace first: a failure refuses the removal, so asking again finishes it.
    await this.#unannotateTrace({ projectId, id, by });
    const isRemoved = await this.options.feedback.removeOwn({
      projectId,
      experimentId,
      id,
      userId: by.id,
    });
    if (!isRemoved) throw new ExperimentResultFeedbackNotFoundError(id);
  }

  async list(input: ListResultFeedbackInput): Promise<ResultFeedbackList> {
    const { projectId, experimentId, runId } = input;
    await this.options.experiments.getById({ projectId, id: experimentId });
    const read = await this.options.feedback.findOfExperiment({
      projectId,
      experimentId,
      limit: RESULT_FEEDBACK_READ_LIMIT + 1,
    });
    const isTruncated = read.length > RESULT_FEEDBACK_READ_LIMIT;
    const rows = read.slice(0, RESULT_FEEDBACK_READ_LIMIT);
    // The common case: nobody has rated anything, so the run is not read at all.
    if (rows.length === 0) return { entries: [], categories: [], isTruncated: false };

    const cells = await this.options.runs.findStoredCells({
      tenantId: projectId,
      experimentId,
      runId,
      rowIndices: [...new Set(rows.filter((row) => !row.traceId).map((row) => row.rowIndex))],
      traceIds: [...new Set(rows.flatMap((row) => (row.traceId ? [row.traceId] : [])))],
    });
    const shown = rows.flatMap((row) => {
      const match = matchFeedback({ feedback: row, cells });
      if (match.kind === "match") return [{ row, isStoredInRun: true }];
      // A traced verdict whose cell the run has not stored yet stays, so a rerun does not blink it.
      if (match.kind === "absent" && row.traceId) return [{ row, isStoredInRun: false }];
      return [];
    });
    const names = await this.#namesOf(
      shown.flatMap((item) => (item.row.userId ? [item.row.userId] : [])),
    );
    return {
      entries: shown.map(({ row, isStoredInRun }) => entryOf({ row, names, isStoredInRun })),
      categories: categoriesOf(rows),
      isTruncated,
    };
  }

  /**
   * Experiment's part of an account's erasure (§9.1): the verdicts in the projects deleted with it
   * go, and the rest stay without the person's name. Safe to repeat.
   */
  async forgetUser({
    userId,
    erasedProjectIds,
  }: Readonly<{ userId: string; erasedProjectIds: readonly string[] }>): Promise<void> {
    for (const projectId of erasedProjectIds) {
      await this.options.feedback.deleteOfProject({ projectId });
    }
    await this.options.feedback.forgetAuthor({ userId });
  }

  /** The verdicts a run still holds, for the experiment a slug or an id names (the REST read). */
  async listBySlug(
    input: Readonly<{ projectId: string; slug: string; runId: string }>,
  ): Promise<RunFeedbackResponse> {
    const { projectId, slug, runId } = input;
    const experiment = await this.options.experiments.getBySlugOrId({
      projectId,
      slugOrId: slug,
    });
    const { entries, isTruncated } = await this.list({
      projectId,
      experimentId: experiment.id,
      runId,
    });
    return {
      feedback: entries
        .filter((entry) => entry.isStoredInRun)
        .map(({ isStoredInRun: _stored, runId: _run, ...entry }) => entry),
      isTruncated,
    };
  }

  /** The cell the person rated, read from the run as stored now. */
  async #storedCellOf(
    input: SetResultFeedbackInput,
  ): Promise<{ cell: StoredResultCell; runId: string }> {
    const { projectId, experimentId, runId, rowIndex, traceId } = input;
    const wanted = traceId || null;
    const cells = await this.options.runs.findStoredCells({
      tenantId: projectId,
      experimentId,
      runId,
      rowIndices: wanted ? [] : [rowIndex],
      traceIds: wanted ? [wanted] : [],
    });
    const pick = pickCell({ cells, input });
    if (pick.kind === "found") return { cell: pick.cell, runId };
    if (pick.kind === "ambiguous") throw new ExperimentResultChangedError({ runId, rowIndex });
    // Overlapping runs: the board names the last run started, which may not hold this output.
    const elsewhere = wanted
      ? await this.options.runs.findCellOfTrace({
          tenantId: projectId,
          experimentId,
          targetId: input.targetId,
          traceId: wanted,
          rowIndex,
        })
      : null;
    if (elsewhere) {
      // Several rows share the trace and none is the one asked for: never guess.
      if (elsewhere.cell.rowIndex !== rowIndex && elsewhere.distinctRows > 1) {
        throw new ExperimentResultChangedError({ runId, rowIndex });
      }
      return { cell: elsewhere.cell, runId: elsewhere.runId };
    }
    throw new ExperimentResultNotStoredError({ runId, rowIndex });
  }

  /** Whether the output a verdict was just written for is still stored. */
  async #isStillStored(input: SetResultFeedbackInput): Promise<boolean> {
    try {
      await this.#storedCellOf(input);
      return true;
    } catch (error) {
      if (error instanceof ExperimentResultNotStoredError) return false;
      throw error;
    }
  }

  /**
   * Keeps the verdict as the person's annotation of the trace, under the verdict's own id, so a
   * change rewrites the same annotation. The verdict is already saved: a failure here is logged.
   */
  async #annotateTrace({
    row,
    by,
    isCommentSent,
  }: {
    row: ResultFeedbackRow;
    by: Author;
    isCommentSent: boolean;
  }): Promise<void> {
    const annotations = this.options.traceAnnotations;
    if (!annotations || !row.traceId) return;
    const review = {
      projectId: row.projectId,
      traceId: row.traceId,
      comment: row.comment ?? "",
      isThumbsUp: row.verdict === "up",
      actorId: by.id,
    };
    try {
      const existing = await this.#mirrorOf({ projectId: row.projectId, id: row.id });
      // Only the person's own annotation, which this rating made, is ever written.
      if (existing && existing.userId !== by.id) return;
      if (existing) {
        // Scores the person added on the Annotations page stay, and so does a comment edited
        // there when this rating sent none.
        const scores = annotationApiScoreOptionsSchema.safeParse(existing.scoreOptions);
        await annotations.updateReview({
          ...review,
          comment: isCommentSent ? review.comment : existing.comment,
          id: row.id,
          scoreOptions: scores.success ? scores.data : {},
        });
      } else {
        await annotations.createReview({ ...review, id: row.id, scoreOptions: {} });
      }
    } catch (error) {
      logger.error({ error, feedbackId: row.id }, "Failed to keep a result rating on its trace");
    }
  }

  /**
   * Undoes what the rating wrote on its trace: only the person's own annotation that this rating
   * made. One that also holds scores or an expected output kept from Annotations stays, without
   * the thumb. A failure throws, so the rating stays and the removal can be asked again.
   */
  async #unannotateTrace({
    projectId,
    id,
    by,
  }: {
    projectId: string;
    id: string;
    by: Author;
  }): Promise<void> {
    const annotations = this.options.traceAnnotations;
    if (!annotations) return;
    const mirror = await this.#mirrorOf({ projectId, id });
    if (!mirror || mirror.userId !== by.id) return;
    const scores = annotationApiScoreOptionsSchema.safeParse(mirror.scoreOptions);
    const keptScores = scores.success ? scores.data : {};
    if (Object.keys(keptScores).length === 0 && !mirror.expectedOutput) {
      await annotations.deleteReview({ projectId, annotationId: id }).catch((error: unknown) => {
        if (!(error instanceof AnnotationNotFoundError)) throw error;
      });
      return;
    }
    await annotations.updateReview({
      id,
      projectId,
      traceId: mirror.traceId,
      actorId: by.id,
      comment: mirror.comment,
      isThumbsUp: null,
      scoreOptions: keptScores,
    });
  }

  /** The annotation a rating made on its trace, which carries the rating's id; null when none. */
  async #mirrorOf({ projectId, id }: { projectId: string; id: string }) {
    const annotations = this.options.traceAnnotations;
    if (!annotations) return null;
    return annotations.getById({ projectId, id }).catch((error: unknown) => {
      if (error instanceof AnnotationNotFoundError) return null;
      throw error;
    });
  }

  async #namesOf(userIds: readonly string[]): Promise<Map<string, string | null>> {
    const ids = [...new Set(userIds)];
    const people = await this.options.people.namesOf(ids);
    return new Map(people.map((person) => [person.id, person.name]));
  }
}

/** The one cell a request means among those a run stored; never one of another row's. */
function pickCell({
  cells,
  input,
}: {
  cells: readonly StoredResultCell[];
  input: SetResultFeedbackInput;
}): { kind: "found"; cell: StoredResultCell } | { kind: "absent" | "ambiguous" } {
  const { rowIndex, targetId, runId } = input;
  const wanted = input.traceId || null;
  const found = cells.filter(
    (cell) => cell.targetId === targetId && (wanted ? getTraceId(cell) === wanted : true),
  );
  const fitting = wanted ? found : found.filter((cell) => cell.rowIndex === rowIndex);
  const preferred = fitting.filter((cell) => cell.rowIndex === rowIndex);
  const cell = preferred[0] ?? (fitting.length === 1 ? fitting[0] : undefined);
  if (!cell) return { kind: fitting.length > 1 ? "ambiguous" : "absent" };
  // A traceless request must not rate a cell that has since been given a trace.
  if (!wanted && getTraceId(cell) !== "") {
    throw new ExperimentResultChangedError({ runId, rowIndex });
  }
  return { kind: "found", cell };
}

/** Each category once, newest first, as first spelt; letter case makes no difference. */
function categoriesOf(rows: readonly ResultFeedbackRow[]): string[] {
  const seen = new Map<string, string>();
  for (const { category } of rows) {
    if (category && !seen.has(category.toLowerCase())) seen.set(category.toLowerCase(), category);
  }
  return [...seen.values()].slice(0, RESULT_FEEDBACK_CATEGORY_SUGGESTION_LIMIT);
}

function entryOf({
  row,
  names,
  isStoredInRun,
}: {
  row: ResultFeedbackRow;
  names: ReadonlyMap<string, string | null>;
  isStoredInRun: boolean;
}): ResultFeedbackEntry {
  return {
    id: row.id,
    rowIndex: row.rowIndex,
    targetId: row.targetId,
    traceId: row.traceId,
    runId: row.runId,
    verdict: row.verdict,
    comment: row.comment,
    category: row.category,
    author: row.userId ? { id: row.userId, name: names.get(row.userId) ?? null } : null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    isStoredInRun,
  };
}
