import type { MonitorApi } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";

import type { EvaluationMicrobatchFlagService } from "../../microbatch/services/evaluation-microbatch-flag.service.ts";

/** Whether any online evaluation runs after an evaluator, or that it could not be read. */
export type EvaluationDependentPresence = "some" | "none" | "unread";

const logger = createLogger("langwatch:evaluation:dependent-presence");

type EvaluationDependentPresenceDeps = Readonly<{
  monitors: Pick<MonitorApi, "findDependents">;
  flag: Pick<EvaluationMicrobatchFlagService, "isOnStrictly">;
}>;

/**
 * Whether any online evaluation runs after an evaluator, read when its result is recorded, so a
 * result nothing runs after queues no dependentEvaluations job. ADR-254.
 * @see modules/evaluation/specs/online-evaluation-dependent.feature
 */
export class EvaluationDependentPresenceService {
  static create(deps: EvaluationDependentPresenceDeps): EvaluationDependentPresenceService {
    return new EvaluationDependentPresenceService(deps);
  }

  private constructor(private readonly deps: EvaluationDependentPresenceDeps) {}

  /**
   * `none` with no monitor read while the project's micro-batch is off, since dispatch runs
   * nothing then; `unread` when the flag or the monitors cannot be read, so the result is
   * offered as before.
   */
  async dependentsOf({
    tenantId,
    evaluatorId,
  }: {
    tenantId: string;
    evaluatorId: string;
  }): Promise<EvaluationDependentPresence> {
    try {
      if (!(await this.deps.flag.isOnStrictly(tenantId))) return "none";
      const dependents = await this.deps.monitors.findDependents({
        projectId: tenantId,
        id: evaluatorId,
      });
      return dependents.length > 0 ? "some" : "none";
    } catch (error) {
      logger.warn(
        { tenantId, evaluatorId, error: error instanceof Error ? error.message : String(error) },
        "Could not read which online evaluations run after this evaluator; the result is offered to them",
      );
      return "unread";
    }
  }
}
