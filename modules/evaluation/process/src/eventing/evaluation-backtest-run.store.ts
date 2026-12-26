import type {
  ProjectionStoreContext,
  StateProjectionStore,
  StoredProjectionRead,
} from "@langwatch/eventing";

import type {
  EvaluationBacktestRunRepository,
  StoredBacktestRun,
} from "../repositories/evaluation-backtest-run.repository.ts";
import type { EvaluationBacktestRunState } from "../rules/evaluation-backtest-run.rules.ts";

type BacktestRunStoreDeps = Readonly<{
  runs: Pick<EvaluationBacktestRunRepository, "upsert" | "findById">;
  /** Stamped when the project's own days could not be read: a run is never kept without an end. */
  defaultRetentionDays: () => number;
}>;

/** The projection's view of the run rows: loads one, and stamps the project's retention on it. */
export class EvaluationBacktestRunStore implements StateProjectionStore<EvaluationBacktestRunState> {
  static create(deps: BacktestRunStoreDeps): EvaluationBacktestRunStore {
    return new EvaluationBacktestRunStore(deps);
  }

  private constructor(private readonly deps: BacktestRunStoreDeps) {}

  async get(
    backtestId: string,
    context: ProjectionStoreContext,
  ): Promise<StoredProjectionRead<EvaluationBacktestRunState>> {
    const [projection] = await this.deps.runs.findById({
      projectId: String(context.tenantId),
      backtestId,
    });
    return projection ? { kind: "folded", projection } : { kind: "empty" };
  }

  async store(run: StoredBacktestRun, context: ProjectionStoreContext): Promise<void> {
    await this.deps.runs.upsert({
      projectId: String(context.tenantId),
      run,
      retentionDays: context.retentionPolicy?.traces ?? this.deps.defaultRetentionDays(),
    });
  }
}
