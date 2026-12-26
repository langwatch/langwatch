import type {
  BacktestAnswerCount,
  EvaluationBacktestRunRow,
} from "../../rules/evaluation-backtest-run.rules.ts";
import type {
  EvaluationBacktestRowRepository,
  EvaluationBacktestRunRepository,
  StoredBacktestRun,
} from "../evaluation-backtest-run.repository.ts";

export class MemoryEvaluationBacktestRunRepository implements EvaluationBacktestRunRepository {
  static create(): MemoryEvaluationBacktestRunRepository {
    return new MemoryEvaluationBacktestRunRepository();
  }

  readonly #runs = new Map<string, { projectId: string; run: StoredBacktestRun }>();

  private constructor() {}

  async upsert({ projectId, run }: { projectId: string; run: StoredBacktestRun }): Promise<void> {
    this.#runs.set(`${projectId}/${run.state.backtestId}`, { projectId, run });
  }

  async findById({
    projectId,
    backtestId,
  }: {
    projectId: string;
    backtestId: string;
  }): Promise<StoredBacktestRun[]> {
    const found = this.#runs.get(`${projectId}/${backtestId}`);
    return found ? [found.run] : [];
  }

  async findLatest(input: {
    projectId: string;
    monitorId: string | null;
    userId: string;
    sinceMs: number;
    untilMs: number;
  }): Promise<StoredBacktestRun[]> {
    return [...this.#runs.values()]
      .filter(
        ({ projectId, run: { state } }) =>
          projectId === input.projectId &&
          state.monitorId === input.monitorId &&
          (input.monitorId !== null || state.userId === input.userId) &&
          state.startedAt >= input.sinceMs &&
          state.startedAt <= input.untilMs,
      )
      .map(({ run }) => run)
      .toSorted((a, b) => b.state.startedAt - a.state.startedAt)
      .slice(0, 1);
  }
}

type StoredRow = { projectId: string; backtestId: string; row: EvaluationBacktestRunRow };

export class MemoryEvaluationBacktestRowRepository implements EvaluationBacktestRowRepository {
  /** `isRemoved` says which traces were archived or erased, which the store cannot know. */
  static create({
    isRemoved = () => false,
  }: { isRemoved?: (traceId: string) => boolean } = {}): MemoryEvaluationBacktestRowRepository {
    return new MemoryEvaluationBacktestRowRepository(isRemoved);
  }

  readonly #rows = new Map<string, StoredRow>();

  private constructor(private readonly isRemoved: (traceId: string) => boolean) {}

  async upsertRows({
    projectId,
    backtestId,
    rows,
  }: {
    projectId: string;
    backtestId: string;
    rows: readonly EvaluationBacktestRunRow[];
  }): Promise<void> {
    for (const row of rows) {
      this.#rows.set(`${projectId}/${backtestId}/${row.position}`, { projectId, backtestId, row });
    }
  }

  async findBetween({
    start,
    end,
    ...run
  }: {
    projectId: string;
    backtestId: string;
    start: number;
    end: number;
  }): Promise<EvaluationBacktestRunRow[]> {
    return this.rowsOf(run).filter(({ position }) => position >= start && position < end);
  }

  async findJudged({
    onlyDisagreeing,
    offset,
    limit,
    ...run
  }: {
    projectId: string;
    backtestId: string;
    onlyDisagreeing: boolean;
    offset: number;
    limit: number;
  }): Promise<EvaluationBacktestRunRow[]> {
    return this.listedOf(run)
      .filter(({ agrees }) => !onlyDisagreeing || agrees === false)
      .slice(offset, offset + limit);
  }

  async countAnswers(run: {
    projectId: string;
    backtestId: string;
  }): Promise<BacktestAnswerCount[]> {
    const counts = new Map<string, BacktestAnswerCount>();
    for (const { status, passed, label, score } of this.listedOf(run)) {
      if (status === "claimed") continue;
      const key = JSON.stringify([status, passed, label]);
      const { count = 0, lowestScore = null, highestScore = null } = counts.get(key) ?? {};
      const scores = [lowestScore, highestScore, score].filter((one) => one !== null);
      counts.set(key, {
        status,
        passed,
        label,
        count: count + 1,
        lowestScore: scores.length === 0 ? null : Math.min(...scores),
        highestScore: scores.length === 0 ? null : Math.max(...scores),
      });
    }
    return [...counts.values()].toSorted((a, b) => b.count - a.count).slice(0, 10);
  }

  async eraseTraces({
    tenantId,
    traceIds,
  }: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<void> {
    for (const [key, { projectId, row }] of this.#rows) {
      if (projectId === tenantId && row.traceId !== null && traceIds.includes(row.traceId)) {
        this.#rows.delete(key);
      }
    }
  }

  private listedOf(run: { projectId: string; backtestId: string }): EvaluationBacktestRunRow[] {
    return this.rowsOf(run).filter(
      ({ status, traceId }) =>
        status !== "claimed" && (traceId === null || !this.isRemoved(traceId)),
    );
  }

  private rowsOf(run: { projectId: string; backtestId: string }): EvaluationBacktestRunRow[] {
    return [...this.#rows.values()]
      .filter(
        ({ projectId, backtestId }) => projectId === run.projectId && backtestId === run.backtestId,
      )
      .map(({ row }) => row)
      .toSorted((a, b) => a.position - b.position);
  }
}
