import type { MonitorApi } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";

/** Whether any online evaluation runs after an evaluator, or that it could not be read. */
export type EvaluationDependentPresence = "some" | "none" | "unread";

const logger = createLogger("langwatch:evaluation:dependent-presence");

type EvaluationDependentPresenceDeps = Readonly<{
  monitors: Pick<MonitorApi, "findDependents">;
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

  /** `unread` when the monitors cannot be read: the subscriber then hears the result as before. */
  async dependentsOf({
    tenantId,
    evaluatorId,
  }: {
    tenantId: string;
    evaluatorId: string;
  }): Promise<EvaluationDependentPresence> {
    try {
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
