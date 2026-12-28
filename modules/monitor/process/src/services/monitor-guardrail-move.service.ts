import {
  type EvaluatorApi,
  findEvaluatorDefinitions,
  isRetiredEvaluatorType,
} from "@langwatch/evaluator-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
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

type GuardrailMoveOutcome = "moved" | "changed_during_move" | "failed" | "unknown_check_type";
type GuardrailMoveReport = {
  guardrails: { monitorId: string; projectId: string; outcome: GuardrailMoveOutcome }[];
};

const logger = createLogger("langwatch:monitor:guardrail-move");
const SYSTEM = { type: "system" } as const;
/** Outcomes the next pass tries again, so the organization stays pending. */
const UNFINISHED: ReadonlySet<GuardrailMoveOutcome> = new Set(["changed_during_move", "failed"]);
/** How many ids a guardrail's evaluator tries when members deleted the ones before. */
const EVALUATOR_ID_ATTEMPTS = 10;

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
    // From what is stored, so a pass after one that ended early still moves a linked guardrail.
    let namesRetired = false;
    for (const projectId of projectIds.toSorted()) {
      for (const monitor of await this.deps.repository.findAll({ projectId })) {
        if (monitor.executionMode !== "AS_GUARDRAIL") continue;
        namesRetired ||= isRetiredEvaluatorType(monitor.checkType);
        if (monitor.evaluatorId) continue;
        if (signal?.aborted) {
          return {
            status: "migrated",
            heldReason: "pending",
            report: { ...report, aborted: true },
          };
        }
        const outcome = await this.tryGiveEvaluator(monitor);
        report.guardrails.push({ monitorId: monitor.id, projectId, outcome });
      }
    }
    const moved: TenantMigrationOutcome = namesRetired
      ? await this.moveRetired({ organizationId, signal, report })
      : { status: "finalized", report };
    if (!report.guardrails.some(({ outcome }) => UNFINISHED.has(outcome))) return moved;
    return { status: "migrated", heldReason: "pending", report: moved.report };
  }

  private async moveRetired({
    organizationId,
    signal,
    report,
  }: {
    organizationId: string;
    signal: AbortSignal | undefined;
    report: GuardrailMoveReport;
  }): Promise<TenantMigrationOutcome> {
    const retired = await this.deps.retired.migrateTenant({
      tenantId: organizationId,
      ...(signal ? { signal } : {}),
    });
    return { ...retired, report: { ...report, retired: retired.report } };
  }

  /** One guardrail that fails is reported, and the others still get their evaluator. */
  private async tryGiveEvaluator(monitor: MonitorWithEvaluator): Promise<GuardrailMoveOutcome> {
    try {
      return await this.giveEvaluator(monitor);
    } catch (error) {
      logger.error(
        { error, projectId: monitor.projectId, monitorId: monitor.id },
        "guardrail could not be given an evaluator",
      );
      return "failed";
    }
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

  /**
   * The id comes from the monitor's, so a pass that stopped before the link reuses the row. One a
   * member deleted keeps its id and stays deleted: the next id is tried.
   */
  private async savedEvaluatorOf(monitor: MonitorWithEvaluator): Promise<string> {
    const { projectId, checkType, parameters } = monitor;
    const config = { evaluatorType: checkType, settings: parameters ?? {} };
    for (let attempt = 1; attempt <= EVALUATOR_ID_ATTEMPTS; attempt += 1) {
      const id = `evaluator_guardrail_${monitor.id}${attempt === 1 ? "" : `_${attempt}`}`;
      if (await this.deps.evaluators.findById({ id, projectId })) {
        await this.deps.evaluators.update({ id, projectId, data: { config }, caller: SYSTEM });
        return id;
      }
      try {
        await this.deps.evaluators.create({
          id,
          projectId,
          name: monitor.name,
          type: "evaluator",
          config,
          caller: SYSTEM,
        });
        return id;
      } catch (error) {
        if ((error as { code?: unknown }).code !== "evaluator_id_taken") throw error;
      }
    }
    throw new Error("Every evaluator id of this guardrail is taken");
  }
}
