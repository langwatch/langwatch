import {
  EVALUATOR_ENGINE_MOVE_WAITING_REASONS,
  type EvaluatorApi,
  type EvaluatorEngineMoveItem,
  isRetiredEvaluatorType,
} from "@langwatch/evaluator-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type { TenantMigrationOutcome } from "@langwatch/system-migrations";
import { fromDate } from "@langwatch/time";

import type { MonitorRepository } from "../repositories/monitor.repository.ts";
import { evaluatorTypeOr, monitorParametersOf } from "../rules/monitor-move.rules.ts";

type MonitorRetiredMoveDeps = Readonly<{
  repository: Pick<MonitorRepository, "findAll" | "recordMove">;
  evaluators: Pick<EvaluatorApi, "moveToEngines" | "findById" | "atLabelOrLatest">;
  projects: Pick<ProjectApi, "listIdsByOrganization">;
}>;

type RetiredMoveReport = {
  evaluators: EvaluatorEngineMoveItem[];
  /** Monitors saved while their check type was written; the next pass writes it. */
  changedDuringMove: string[];
};

/**
 * Moves an organization's evaluators of a retired id onto the judge it means (ADR-286), reading
 * the parameters of the monitors that run them, and names that judge on those monitors. It leaves
 * their queries alone. Level-triggered: a second pass finds nothing to move.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
export class MonitorRetiredMoveService {
  static create(deps: MonitorRetiredMoveDeps): MonitorRetiredMoveService {
    return new MonitorRetiredMoveService(deps);
  }

  private constructor(private readonly deps: MonitorRetiredMoveDeps) {}

  async migrateTenant({
    tenantId: organizationId,
    signal,
  }: {
    tenantId: string;
    signal?: AbortSignal;
  }): Promise<TenantMigrationOutcome> {
    const projectIds = await this.deps.projects.listIdsByOrganization({ organizationId });
    const report: RetiredMoveReport = { evaluators: [], changedDuringMove: [] };
    for (const projectId of projectIds.toSorted()) {
      if (signal?.aborted) {
        return { status: "migrated", heldReason: "pending", report: { ...report, aborted: true } };
      }
      await this.moveProject({ projectId, report });
    }
    return outcomeOf(report);
  }

  private async moveProject({
    projectId,
    report,
  }: {
    projectId: string;
    report: RetiredMoveReport;
  }): Promise<void> {
    const monitors = await this.deps.repository.findAll({ projectId });
    const { items } = await this.deps.evaluators.moveToEngines({
      projectId,
      onlyRetired: true,
      monitorParameters: monitorParametersOf(monitors),
      dryRun: false,
    });
    report.evaluators.push(...items);
    for (const monitor of monitors) {
      if (!(await this.namesItsJudge(monitor))) report.changedDuringMove.push(monitor.id);
    }
  }

  /** Writes the check type of the version the monitor runs; false when it changed meanwhile. */
  private async namesItsJudge(monitor: MonitorWithEvaluator): Promise<boolean> {
    const { id, projectId, evaluatorId, checkType, evaluatorLabel } = monitor;
    if (!evaluatorId || !isRetiredEvaluatorType(checkType)) return true;
    const evaluator = await this.deps.evaluators.findById({ id: evaluatorId, projectId });
    if (!evaluator) return true;
    const version = await this.deps.evaluators.atLabelOrLatest({
      evaluator,
      label: evaluatorLabel ?? null,
    });
    const judge = evaluatorTypeOr({ version, fallback: checkType });
    if (judge === checkType) return true;
    return this.deps.repository.recordMove({
      id,
      projectId,
      revision: fromDate(monitor.updatedAt),
      readCheckType: checkType,
      checkType: judge,
    });
  }
}

/** Finalized once nothing waits; a wait that ends on its own settles with its reasons reported. */
function outcomeOf(report: RetiredMoveReport): TenantMigrationOutcome {
  if (report.changedDuringMove.length > 0) {
    return { status: "migrated", heldReason: "pending", report };
  }
  const waits = report.evaluators.some(
    ({ reason }) => reason !== null && EVALUATOR_ENGINE_MOVE_WAITING_REASONS.has(reason),
  );
  return { status: waits ? "migrated" : "finalized", report };
}
