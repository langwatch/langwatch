import {
  type EvaluatorApi,
  findEvaluatorDefinitions,
  isRetiredEvaluatorType,
} from "@langwatch/evaluator-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type { TenantMigrationOutcome } from "@langwatch/system-migrations";
import { fromDate } from "@langwatch/time";

import type { MonitorRepository } from "../repositories/monitor.repository.ts";

type MonitorGuardrailMoveDeps = Readonly<{
  repository: Pick<MonitorRepository, "findAll" | "recordMove">;
  evaluators: Pick<EvaluatorApi, "create" | "findById" | "update">;
  projects: Pick<ProjectApi, "listIdsByOrganization">;
  /** Names the judge on a guardrail whose check is of a retired id (ADR-286). */
  retired: Readonly<{
    migrateTenant: (input: {
      tenantId: string;
      signal?: AbortSignal;
    }) => Promise<TenantMigrationOutcome>;
  }>;
}>;

type GuardrailMoveOutcome = "moved" | "changed_during_move" | "unknown_check_type";
type GuardrailMoveReport = {
  guardrails: { monitorId: string; projectId: string; outcome: GuardrailMoveOutcome }[];
};

const SYSTEM = { type: "system" } as const;

/**
 * Gives each guardrail online evaluation without a saved evaluator one, holding the check type
 * and settings it runs with, so they can be read and edited. The check itself does not change.
 * @see modules/monitor/specs/monitor-move-to-queries.feature
 */
export class MonitorGuardrailMoveService {
  static create(deps: MonitorGuardrailMoveDeps): MonitorGuardrailMoveService {
    return new MonitorGuardrailMoveService(deps);
  }

  private constructor(private readonly deps: MonitorGuardrailMoveDeps) {}

  async migrateTenant({
    tenantId: organizationId,
    signal,
  }: {
    tenantId: string;
    signal?: AbortSignal;
  }): Promise<TenantMigrationOutcome> {
    const projectIds = await this.deps.projects.listIdsByOrganization({ organizationId });
    const report: GuardrailMoveReport = { guardrails: [] };
    let hasRetired = false;
    for (const projectId of projectIds.toSorted()) {
      for (const monitor of await this.deps.repository.findAll({ projectId })) {
        if (monitor.executionMode !== "AS_GUARDRAIL" || monitor.evaluatorId) continue;
        if (signal?.aborted) {
          return {
            status: "migrated",
            heldReason: "pending",
            report: { ...report, aborted: true },
          };
        }
        const outcome = await this.giveEvaluator(monitor);
        report.guardrails.push({ monitorId: monitor.id, projectId, outcome });
        hasRetired ||= outcome === "moved" && isRetiredEvaluatorType(monitor.checkType);
      }
    }
    if (report.guardrails.some(({ outcome }) => outcome === "changed_during_move")) {
      return { status: "migrated", heldReason: "pending", report };
    }
    if (!hasRetired) return { status: "finalized", report };
    const retired = await this.deps.retired.migrateTenant({
      tenantId: organizationId,
      ...(signal ? { signal } : {}),
    });
    return { ...retired, report: { ...report, retired: retired.report } };
  }

  private async giveEvaluator(monitor: MonitorWithEvaluator): Promise<GuardrailMoveOutcome> {
    const { id, projectId, checkType } = monitor;
    if (!isRetiredEvaluatorType(checkType) && findEvaluatorDefinitions(checkType).length === 0) {
      return "unknown_check_type";
    }
    const evaluatorId = await this.savedEvaluatorOf(monitor);
    const linked = await this.deps.repository.recordMove({
      id,
      projectId,
      revision: fromDate(monitor.updatedAt),
      readCheckType: checkType,
      checkType,
      evaluatorId,
    });
    return linked ? "moved" : "changed_during_move";
  }

  /** The id comes from the monitor's, so a pass that stopped before the link reuses the row. */
  private async savedEvaluatorOf(monitor: MonitorWithEvaluator): Promise<string> {
    const { projectId, checkType, parameters } = monitor;
    const id = `evaluator_guardrail_${monitor.id}`;
    const config = { evaluatorType: checkType, settings: parameters ?? {} };
    if (await this.deps.evaluators.findById({ id, projectId })) {
      await this.deps.evaluators.update({ id, projectId, data: { config }, caller: SYSTEM });
      return id;
    }
    await this.deps.evaluators.create({
      id,
      projectId,
      name: monitor.name,
      type: "evaluator",
      config,
      caller: SYSTEM,
    });
    return id;
  }
}
