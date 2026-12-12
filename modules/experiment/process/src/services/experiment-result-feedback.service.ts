import {
  ExperimentResultChangedError,
  ExperimentResultFeedbackNotFoundError,
  ExperimentResultNotStoredError,
  type ListResultFeedbackInput,
  type RemoveResultFeedbackInput,
  type ResultFeedbackEntry,
  type ResultFeedbackList,
  type SetResultFeedbackInput,
} from "@langwatch/experiment-contract";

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

/** How many of an experiment's verdicts one read looks at, newest first. */
export const RESULT_FEEDBACK_READ_LIMIT = 5000;

type Author = Readonly<{ id: string }>;

/**
 * Thumbs and comments on stored outputs. A verdict names the output it judged by a key computed
 * here from what the run stored, never from what the browser sent, and shows only while the run
 * still holds that output.
 */
export class ExperimentResultFeedbackService {
  private constructor(
    private readonly options: {
      feedback: ExperimentResultFeedbackRepository;
      runs: Pick<ExperimentRunRepository, "findStoredCells">;
      experiments: Pick<ExperimentService, "getById">;
      people: Pick<ExperimentPeopleRepository, "namesOf">;
      newId: () => string;
    },
  ) {}

  static create(options: {
    feedback: ExperimentResultFeedbackRepository;
    runs: Pick<ExperimentRunRepository, "findStoredCells">;
    experiments: Pick<ExperimentService, "getById">;
    people: Pick<ExperimentPeopleRepository, "namesOf">;
    newId: () => string;
  }): ExperimentResultFeedbackService {
    return new ExperimentResultFeedbackService(options);
  }

  async set(input: SetResultFeedbackInput, by: Author): Promise<ResultFeedbackEntry> {
    const { projectId, experimentId, runId } = input;
    await this.options.experiments.getById({ projectId, id: experimentId });
    const cell = await this.#storedCellOf(input);
    if (!hasOutput(cell)) {
      throw new ExperimentResultNotStoredError({ runId, rowIndex: input.rowIndex });
    }
    const comment = input.comment?.trim();
    const row = await this.options.feedback.upsert({
      id: this.options.newId(),
      projectId,
      experimentId,
      resultKey: getResultKey(cell),
      runId,
      rowIndex: cell.rowIndex,
      targetId: cell.targetId,
      traceId: getTraceId(cell) || null,
      userId: by.id,
      verdict: input.verdict,
      comment: comment ? comment : null,
    });
    const names = await this.#namesOf([row]);
    return entryOf({ row, names, isStoredInRun: true });
  }

  async remove(input: RemoveResultFeedbackInput, by: Author): Promise<void> {
    const { projectId, experimentId, id } = input;
    await this.options.experiments.getById({ projectId, id: experimentId });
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
    if (rows.length === 0) return { entries: [], isTruncated: false };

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
    const names = await this.#namesOf(shown.map((item) => item.row));
    return {
      entries: shown.map(({ row, isStoredInRun }) => entryOf({ row, names, isStoredInRun })),
      isTruncated,
    };
  }

  /** The cell the person rated, read from the run as stored now. */
  async #storedCellOf(input: SetResultFeedbackInput): Promise<StoredResultCell> {
    const { projectId, experimentId, runId, rowIndex, targetId, traceId } = input;
    const wanted = traceId ? traceId : null;
    const cells = await this.options.runs.findStoredCells({
      tenantId: projectId,
      experimentId,
      runId,
      rowIndices: wanted ? [] : [rowIndex],
      traceIds: wanted ? [wanted] : [],
    });
    const found = cells.filter(
      (cell) => cell.targetId === targetId && (wanted ? getTraceId(cell) === wanted : true),
    );
    const fitting = wanted ? found : found.filter((cell) => cell.rowIndex === rowIndex);
    const preferred = fitting.filter((cell) => cell.rowIndex === rowIndex);
    const cell = preferred[0] ?? (fitting.length === 1 ? fitting[0] : undefined);
    if (!cell) {
      if (fitting.length > 1) throw new ExperimentResultChangedError({ runId, rowIndex });
      throw new ExperimentResultNotStoredError({ runId, rowIndex });
    }
    if (!wanted && getTraceId(cell) !== "") {
      throw new ExperimentResultChangedError({ runId, rowIndex });
    }
    return cell;
  }

  async #namesOf(rows: readonly ResultFeedbackRow[]): Promise<Map<string, string | null>> {
    const ids = [...new Set(rows.flatMap((row) => (row.userId ? [row.userId] : [])))];
    const people = await this.options.people.namesOf(ids);
    return new Map(people.map((person) => [person.id, person.name]));
  }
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
    author: row.userId ? { id: row.userId, name: names.get(row.userId) ?? null } : null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    isStoredInRun,
  };
}
