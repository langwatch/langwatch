import {
  onlineEvaluationEstimateInputSchema,
  type EvaluationApi,
} from "@langwatch/evaluation-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import {
  monitorModelsOf,
  monitorQueryLevelOf,
  withoutQueryOnlyPrecondition,
  type MonitorSpendingAsker,
  type MonitorSpendingPreview,
  type MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";

import { monitorEvaluatorReadsOf } from "../rules/monitor-evaluator-reads.rules.ts";
import type { MonitorParametersService } from "./monitor-parameters.service.ts";

const logger = createLogger("langwatch:monitor:spending");

/** The content a price holds for: any other query, judge or share costs something else. */
export type PricedMonitor = Pick<
  MonitorWithEvaluator,
  | "projectId"
  | "executionMode"
  | "level"
  | "sample"
  | "query"
  | "preconditions"
  | "parameters"
  | "evaluatorId"
  | "evaluatorLabel"
  | "schedule"
>;

type MonitorSpendingEstimateServiceOptions = Readonly<{
  evaluators: Pick<EvaluatorApi, "findByIdWithFields">;
  estimates: Pick<EvaluationApi, "findCachedOnlineEvaluationCosts">;
  /** The operator's settings switch, so the model read here is the one a run calls. */
  switches: Pick<MonitorParametersService, "readRecoveryDisabled">;
}>;

/**
 * What an online evaluation costs a day, only where someone just had that estimated: it counts
 * nothing itself, so a card never waits for a query. Spec: langy-spending-confirmation.feature
 */
export class MonitorSpendingEstimateService {
  static create(options: MonitorSpendingEstimateServiceOptions): MonitorSpendingEstimateService {
    return new MonitorSpendingEstimateService(options);
  }

  private constructor(private readonly options: MonitorSpendingEstimateServiceOptions) {}

  /** Null when no estimate is known, one that cannot be read included. */
  async lastEstimate({
    monitor,
    by: { askerId },
  }: {
    monitor: PricedMonitor;
    by: MonitorSpendingAsker;
  }): Promise<MonitorSpendingPreview["estimated"]> {
    if (askerId === null) return null;
    try {
      return await this.cached({ monitor, askerId });
    } catch (error) {
      logger.warn(
        { projectId: monitor.projectId, error },
        "Could not read the last estimate of an online evaluation; showing none",
      );
      return null;
    }
  }

  private async cached({
    monitor,
    askerId,
  }: {
    monitor: PricedMonitor;
    askerId: string;
  }): Promise<MonitorSpendingPreview["estimated"]> {
    const { projectId, evaluatorId, query, parameters } = monitor;
    if (!query || !evaluatorId || !isEstimable(monitor)) return null;
    const evaluator = await this.options.evaluators.findByIdWithFields({
      id: evaluatorId,
      projectId,
    });
    if (!evaluator) return null;
    // A model the monitor names itself is not the one the evaluator was priced on.
    const recoveryDisabled = await this.options.switches.readRecoveryDisabled();
    const { models, isOwn } = monitorModelsOf({ evaluator, parameters, recoveryDisabled });
    if (isOwn && models.length > 0) return null;

    const conditions = onlineEvaluationEstimateInputSchema.shape.preconditions.parse(
      withoutQueryOnlyPrecondition(monitor.preconditions) ?? undefined,
    );
    const [estimated] = await this.options.estimates.findCachedOnlineEvaluationCosts(
      {
        projectId,
        level: monitorQueryLevelOf(monitor.level),
        query,
        sample: monitor.sample,
        engine: monitorEvaluatorReadsOf(evaluator).engine,
        ...(conditions?.length ? { preconditions: conditions } : {}),
      },
      { askerId },
    );
    return estimated ?? null;
  }
}

/** An estimate prices runs on live traffic of the newest version. */
function isEstimable({ executionMode, evaluatorLabel, schedule }: PricedMonitor): boolean {
  // An estimate counts each day once, which a window of its own length does not.
  const readsEachDayOnce = schedule?.windowDays === undefined;
  return executionMode === "ON_MESSAGE" && !evaluatorLabel && readsEachDayOnce;
}
