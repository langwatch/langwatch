import {
  compareStuckRuns,
  UNFINISHED_RUN_STATUSES,
} from "../../rules/evaluation-stuck-run.rules.ts";
import type {
  EvaluationStuckRunRepository,
  StuckRunCursor,
  StuckRunPage,
} from "../evaluation-stuck-run.repository.ts";
import type { MemoryEvaluationRunRepository } from "./memory.evaluation-run.repository.ts";

const UNFINISHED: ReadonlySet<string> = new Set(UNFINISHED_RUN_STATUSES);

/** The memory runs' unfinished ones, oldest change first, as the ClickHouse read orders them. */
export class MemoryEvaluationStuckRunRepository implements EvaluationStuckRunRepository {
  static create({
    runs,
  }: {
    runs: MemoryEvaluationRunRepository;
  }): MemoryEvaluationStuckRunRepository {
    return new MemoryEvaluationStuckRunRepository(runs);
  }

  private constructor(private readonly runs: MemoryEvaluationRunRepository) {}

  async findStuck(input: {
    updatedAfterMs: number;
    updatedBeforeMs: number;
    after?: StuckRunCursor;
    limit: number;
  }): Promise<StuckRunPage> {
    const runs = [...this.runs.findEveryRun()]
      .filter(
        ({ run }) =>
          UNFINISHED.has(run.status) &&
          run.updatedAt >= input.updatedAfterMs &&
          run.updatedAt < input.updatedBeforeMs,
      )
      .map(({ tenantId, run }) => ({
        tenantId,
        evaluationId: run.evaluationId,
        traceId: run.traceId,
        status: run.status,
        updatedAtMs: run.updatedAt,
      }))
      .filter((run) => input.after === undefined || compareStuckRuns(run, input.after) > 0)
      .toSorted(compareStuckRuns)
      .slice(0, input.limit);
    return { runs, everyPlacementRead: true };
  }
}
