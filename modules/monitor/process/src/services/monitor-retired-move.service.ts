import {
  EVALUATOR_ENGINE_MOVE_WAITING_REASONS,
  type EvaluatorApi,
  type EvaluatorEngineMoveItem,
  isRetiredEvaluatorType,
  readRetiredEvaluator,
} from "@langwatch/evaluator-contract";
import type { MonitorMoveReport, MonitorWithEvaluator } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type { TenantMigrationOutcome } from "@langwatch/system-migrations";
import { fromDate } from "@langwatch/time";

import type { MonitorRepository } from "../repositories/monitor.repository.ts";
import { evaluatorTypeOr, monitorParametersOf } from "../rules/monitor-move.rules.ts";
import type { MonitorMoveHoldService } from "./monitor-move-hold.service.ts";

type MonitorRetiredMoveDeps = Readonly<{
  repository: Pick<MonitorRepository, "findAll" | "recordMove">;
  evaluators: Pick<EvaluatorApi, "moveToEngines" | "findById" | "atLabelOrLatest">;
  projects: Pick<ProjectApi, "findLiveNonGovernanceIdsByOrganization">;
  holds: Pick<MonitorMoveHoldService, "holdsOf">;
}>;

type RetiredMoveReport = {
  /** How many live projects it had; none, and its first project opens it again. */
  projects: number;
  held: MonitorMoveReport["held"][number][];
  evaluators: EvaluatorEngineMoveItem[];
  /** Online evaluations switched off: their check's service was never set up (ADR-288). */
  switchedOff: string[];
  /** Monitors saved while their check type was written; the next pass writes it. */
  changedDuringMove: string[];
};

/**
 * Moves an organization's evaluators of a retired id onto the judge it means (ADR-286), reading
 * the parameters of the monitors that run them, and names that judge on those monitors, or switches
 * off an online evaluation that never judged. Their queries stay. A second pass moves nothing.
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
    // An archived project has no scope to read its models in, and runs nothing.
    const projectIds = await this.deps.projects.findLiveNonGovernanceIdsByOrganization({
      organizationId,
    });
    const report: RetiredMoveReport = {
      projects: projectIds.length,
      held: [],
      evaluators: [],
      switchedOff: [],
      changedDuringMove: [],
    };
    for (const projectId of projectIds.toSorted()) {
      if (signal?.aborted) {
        return { status: "migrated", heldReason: "pending", report: { ...report, aborted: true } };
      }
      const holds = await this.deps.holds.holdsOf({ projectId, organizationId });
      report.held.push(...holds);
      if (holds.length > 0) continue;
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
    const neverJudged = new Set(
      items.flatMap(({ evaluatorId, reason }) => (reason === "never_judged" ? [evaluatorId] : [])),
    );
    for (const monitor of monitors) {
      const isUnjudged = neverJudged.has(monitor.evaluatorId ?? "");
      if (!isUnjudged && !isRetiredEvaluatorType(monitor.checkType)) continue;
      const runs = await this.evaluatorTypeRunBy(monitor);
      const isWritten =
        isUnjudged && needsService(runs)
          ? await this.switchesOff({ monitor, report })
          : await this.namesItsJudge({ monitor, judge: runs });
      if (!isWritten) report.changedDuringMove.push(monitor.id);
    }
  }

  /**
   * An online evaluation that never judged anything is off; false when it changed meanwhile. A
   * guardrail stays on, as the gateway refuses every call of one whose monitor is off.
   */
  private async switchesOff({
    monitor,
    report,
  }: {
    monitor: MonitorWithEvaluator;
    report: RetiredMoveReport;
  }): Promise<boolean> {
    const { id, projectId, checkType, enabled, executionMode } = monitor;
    if (!enabled || executionMode === "AS_GUARDRAIL") return true;
    const isWritten = await this.deps.repository.recordMove({
      id,
      projectId,
      revision: fromDate(monitor.updatedAt),
      readCheckType: checkType,
      checkType,
      switchOff: true,
    });
    if (isWritten) report.switchedOff.push(id);
    return isWritten;
  }

  /** The evaluator type of the version the monitor runs, at its label or the latest. */
  private async evaluatorTypeRunBy(monitor: MonitorWithEvaluator): Promise<string> {
    const { projectId, evaluatorId, checkType, evaluatorLabel } = monitor;
    if (!evaluatorId) return checkType;
    const evaluator = await this.deps.evaluators.findById({ id: evaluatorId, projectId });
    if (!evaluator) return checkType;
    const version = await this.deps.evaluators.atLabelOrLatest({
      evaluator,
      label: evaluatorLabel ?? null,
    });
    return evaluatorTypeOr({ version, fallback: checkType });
  }

  /** Writes the check type of the version the monitor runs; false when it changed meanwhile. */
  private async namesItsJudge({
    monitor,
    judge,
  }: {
    monitor: MonitorWithEvaluator;
    judge: string;
  }): Promise<boolean> {
    const { id, projectId, checkType } = monitor;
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

/** Whether the id is of a retired check that judged only where its service was set up. */
function needsService(evaluatorType: string): boolean {
  const reading = readRetiredEvaluator({ evaluatorType, settings: undefined });
  return reading.kind === "retired" && reading.neededService !== undefined;
}

/** Finalized once nothing waits; a wait that ends on its own settles with its reasons reported. */
function outcomeOf(report: RetiredMoveReport): TenantMigrationOutcome {
  const unread = report.held.some(({ reason }) => reason === "editor_flag_unreadable");
  if (unread || report.changedDuringMove.length > 0) {
    return { status: "migrated", heldReason: "pending", report };
  }
  if (report.held.length > 0) return { status: "migrated", heldReason: "person", report };
  const waits = report.evaluators.some(
    ({ reason }) => reason !== null && EVALUATOR_ENGINE_MOVE_WAITING_REASONS.has(reason),
  );
  return { status: waits ? "migrated" : "finalized", report };
}
