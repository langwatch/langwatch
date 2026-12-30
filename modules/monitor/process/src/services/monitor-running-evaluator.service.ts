import type {
  MonitorRunningEvaluator,
  MonitorsOfEvaluatorInput,
} from "@langwatch/monitor-contract";

import type { MonitorRepository } from "../repositories/monitor.repository.ts";
import { runsByItself } from "../rules/monitor-spending-change.rules.ts";

type MonitorRunningEvaluatorServiceOptions = Readonly<{
  repository: Pick<MonitorRepository, "findAll">;
}>;

/** Which online evaluations a change of an evaluator reaches at once. */
export class MonitorRunningEvaluatorService {
  static create(options: MonitorRunningEvaluatorServiceOptions): MonitorRunningEvaluatorService {
    return new MonitorRunningEvaluatorService(options);
  }

  private constructor(private readonly options: MonitorRunningEvaluatorServiceOptions) {}

  /** The ones that judge something by themselves with this evaluator, whatever label they run. */
  async findRunning({
    projectId,
    evaluatorId,
  }: MonitorsOfEvaluatorInput): Promise<MonitorRunningEvaluator[]> {
    const monitors = await this.options.repository.findAll({ projectId });

    return monitors
      .filter((monitor) => monitor.evaluatorId === evaluatorId && runsByItself(monitor))
      .map(({ id, name, evaluatorLabel }) => ({
        id,
        name,
        evaluatorLabel: evaluatorLabel ?? null,
      }));
  }
}
