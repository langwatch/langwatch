import {
  MonitorQueryInvalidError,
  monitorChainPlace,
  monitorDependencyGraphOf,
  monitorDependencyCheck,
  monitorRunsAfterOf,
  type MonitorDependent,
  type MonitorIdInput,
  type MonitorMatchPlan,
} from "@langwatch/monitor-contract";

import type { MonitorRepository } from "../repositories/monitor.repository.ts";
import { monitorDependencyIssue } from "../rules/monitor-dependency.rules.ts";

type MonitorDependencyServiceOptions = Readonly<{
  repository: Pick<MonitorRepository, "findAll">;
}>;

/**
 * The project's online evaluations as a graph of which runs after which: a save that loops or
 * chains too deep is refused, and a reported result finds the evaluations that run after it.
 * ADR-249. @see modules/monitor/specs/monitor-dependent-evaluations.feature
 */
export class MonitorDependencyService {
  static create(options: MonitorDependencyServiceOptions): MonitorDependencyService {
    return new MonitorDependencyService(options);
  }

  private constructor(private readonly options: MonitorDependencyServiceOptions) {}

  /**
   * Refuses a write whose plan makes the evaluation run after itself or chain too deep. A plan
   * that depends on nothing cannot close a loop or lengthen a chain past what it ends.
   * @throws MonitorQueryInvalidError with query_dependency_cycle or query_dependency_chain_too_deep
   */
  async assertSavable(input: {
    projectId: string;
    /** Absent for a new evaluation, which nothing runs after yet. */
    monitorId?: string | undefined;
    matchPlan: MonitorMatchPlan | null | undefined;
  }): Promise<void> {
    const dependsOn = monitorRunsAfterOf(input.matchPlan);
    if (dependsOn.length === 0) return;
    const monitors = await this.options.repository.findAll({ projectId: input.projectId });
    const monitorId = input.monitorId ?? "";
    const problem = monitorDependencyCheck({
      graph: monitorDependencyGraphOf(monitors.filter((monitor) => monitor.id !== monitorId)),
      monitorId,
      dependsOn,
    });
    if (problem.kind === "savable") return;
    const names = new Map(monitors.map((monitor) => [monitor.id, monitor.name]));
    throw new MonitorQueryInvalidError([
      monitorDependencyIssue({ problem, nameOf: (id) => names.get(id) ?? id }),
    ]);
  }

  /** The enabled per-message evaluations that read this one's result, each with its chain place. */
  async findDependents(input: MonitorIdInput): Promise<MonitorDependent[]> {
    const monitors = await this.options.repository.findAll({ projectId: input.projectId });
    const graph = monitorDependencyGraphOf(monitors);
    return monitors
      .filter(
        (monitor) =>
          monitor.enabled &&
          monitor.executionMode === "ON_MESSAGE" &&
          monitorRunsAfterOf(monitor.matchPlan).includes(input.id),
      )
      .map((monitor) => {
        const place = monitorChainPlace({ graph, monitorId: monitor.id });
        return { monitor, chainPlace: Number.isFinite(place) ? place : null };
      });
  }
}
