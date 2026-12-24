import type { EvaluationBacktestRunRow } from "../../rules/evaluation-backtest-run.rules.ts";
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
  }): Promise<StoredBacktestRun[]> {
    return [...this.#runs.values()]
      .filter(
        ({ projectId, run: { state } }) =>
          projectId === input.projectId &&
          state.monitorId === input.monitorId &&
          (input.monitorId !== null || state.userId === input.userId) &&
          state.startedAt >= input.sinceMs,
      )
      .map(({ run }) => run)
      .toSorted((a, b) => b.state.startedAt - a.state.startedAt)
      .slice(0, 1);
  }
}

type StoredRow = { projectId: string; backtestId: string; row: EvaluationBacktestRunRow };

export class MemoryEvaluationBacktestRowRepository implements EvaluationBacktestRowRepository {
  static create(): MemoryEvaluationBacktestRowRepository {
    return new MemoryEvaluationBacktestRowRepository();
  }

  readonly #rows = new Map<string, StoredRow>();

  private constructor() {}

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
    return this.rowsOf(run)
      .filter(
        ({ status, agrees }) => status !== "claimed" && (!onlyDisagreeing || agrees === false),
      )
      .slice(offset, offset + limit);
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

  private rowsOf(run: { projectId: string; backtestId: string }): EvaluationBacktestRunRow[] {
    return [...this.#rows.values()]
      .filter(
        ({ projectId, backtestId }) => projectId === run.projectId && backtestId === run.backtestId,
      )
      .map(({ row }) => row)
      .toSorted((a, b) => a.position - b.position);
  }
}
