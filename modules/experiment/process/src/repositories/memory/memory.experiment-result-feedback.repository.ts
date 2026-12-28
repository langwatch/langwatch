import {
  ExperimentResultFeedbackRepository,
  type ResultFeedbackRow,
  type ResultFeedbackWrite,
} from "../experiment-result-feedback.repository.ts";

/** Verdicts in this process's memory, for tests and a deployment with no Postgres. */
export class MemoryExperimentResultFeedbackRepository extends ExperimentResultFeedbackRepository {
  static create(options: { now?: () => number } = {}): MemoryExperimentResultFeedbackRepository {
    return new MemoryExperimentResultFeedbackRepository(options.now ?? Date.now);
  }

  readonly #rows = new Map<string, ResultFeedbackRow>();

  private constructor(private readonly now: () => number) {
    super();
  }

  async upsert(input: ResultFeedbackWrite): Promise<ResultFeedbackRow> {
    const existing = this.#find(input);
    const at = this.now();
    const row: ResultFeedbackRow = {
      ...input,
      comment: input.comment === undefined ? (existing?.comment ?? null) : input.comment,
      category: input.category === undefined ? (existing?.category ?? null) : input.category,
      id: existing?.id ?? input.id,
      createdAt: existing?.createdAt ?? at,
      updatedAt: at,
    };
    this.#rows.set(row.id, row);
    return row;
  }

  async removeOwn(input: {
    projectId: string;
    experimentId: string;
    id: string;
    userId: string;
  }): Promise<boolean> {
    const row = this.#rows.get(input.id);
    const isOwn =
      row !== undefined &&
      row.projectId === input.projectId &&
      row.experimentId === input.experimentId &&
      row.userId === input.userId;
    if (isOwn) this.#rows.delete(input.id);
    return isOwn;
  }

  async hasOwn(input: {
    projectId: string;
    experimentId: string;
    id: string;
    userId: string;
  }): Promise<boolean> {
    const row = this.#rows.get(input.id);
    return (
      row !== undefined &&
      row.projectId === input.projectId &&
      row.experimentId === input.experimentId &&
      row.userId === input.userId
    );
  }

  async findOfExperiment(input: {
    projectId: string;
    experimentId: string;
    limit: number;
  }): Promise<ResultFeedbackRow[]> {
    return [...this.#rows.values()]
      .filter((row) => row.projectId === input.projectId && row.experimentId === input.experimentId)
      .toSorted((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : -1))
      .slice(0, input.limit);
  }

  async deleteOfTraces(input: { projectId: string; traceIds: readonly string[] }): Promise<void> {
    for (const [id, row] of this.#rows) {
      if (
        row.projectId === input.projectId &&
        row.traceId &&
        input.traceIds.includes(row.traceId)
      ) {
        this.#rows.delete(id);
      }
    }
  }

  async deleteOfProject({ projectId }: { projectId: string }): Promise<void> {
    for (const [id, row] of this.#rows) {
      if (row.projectId === projectId) this.#rows.delete(id);
    }
  }

  async forgetAuthor({ userId }: { userId: string }): Promise<void> {
    for (const [id, row] of this.#rows) {
      if (row.userId === userId) this.#rows.set(id, { ...row, userId: null });
    }
  }

  /** Every stored verdict, for a test to read. */
  findEvery(): ResultFeedbackRow[] {
    return [...this.#rows.values()];
  }

  #find(input: ResultFeedbackWrite): ResultFeedbackRow | undefined {
    return [...this.#rows.values()].find(
      (row) =>
        row.projectId === input.projectId &&
        row.experimentId === input.experimentId &&
        row.resultKey === input.resultKey &&
        row.userId === input.userId,
    );
  }
}
