import type {
  GraphTriggerEvaluationReason,
  GraphTriggerEvaluationResult,
  GraphTriggerSweepCandidate,
} from "@langwatch/automation-contract";
import { DispatchError } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import type { Instant } from "@langwatch/time";

import { AutomationScheduledIntent } from "../eventing/graph-alert-sweep.intent.ts";
import type { AutomationGraphActivity } from "../features/graph-alert/services/automation-graph-activity.service.ts";
import type { GraphTriggerHeartbeatService } from "../features/graph-alert/services/graph-trigger-heartbeat.service.ts";
import type { ValueAlertEvaluatorService } from "../features/value-alert/services/value-alert-evaluator.service.ts";
import type { ValueAlertSweepService } from "../features/value-alert/services/value-alert-sweep.service.ts";

const logger = createLogger("langwatch:automation:scheduled-intents");

/** The alerts on a query's value the same sweep checks beside graph alerts. */
export type AutomationValueAlerts = Readonly<{
  sweep: Pick<ValueAlertSweepService, "decide">;
  evaluator: Pick<ValueAlertEvaluatorService, "evaluate">;
}>;

/** The two schedules, and the graph and value re-checks one of them drives. */
export class AutomationScheduledIntentsService extends AutomationScheduledIntent {
  static create(input: {
    heartbeat: GraphTriggerHeartbeatService;
    graphActivity: AutomationGraphActivity | undefined;
    valueAlerts: AutomationValueAlerts;
  }): AutomationScheduledIntentsService {
    return new AutomationScheduledIntentsService(
      input.heartbeat,
      input.graphActivity,
      input.valueAlerts,
    );
  }

  private constructor(
    private readonly heartbeat: GraphTriggerHeartbeatService,
    private readonly graphActivity: AutomationGraphActivity | undefined,
    private readonly valueAlerts: AutomationValueAlerts,
  ) {
    super();
  }

  /** A value sweep that fails never drops the graph-alert candidates of the same tick. */
  async decideGraphTriggerHeartbeat(now: { now: Instant }): Promise<GraphTriggerSweepCandidate[]> {
    const [graphs, values] = await Promise.all([
      this.heartbeat.decide(now),
      this.valueAlerts.sweep.decide(now).catch((error: unknown) => {
        logger.warn(
          { error: error instanceof Error ? error.message : error },
          "The value alert sweep could not list its candidates; the next tick tries again",
        );
        return [];
      }),
    ]);
    return [...graphs, ...values];
  }

  evaluateGraphTrigger(candidate: {
    triggerId: string;
    projectId: string;
    reason: GraphTriggerEvaluationReason;
  }): Promise<GraphTriggerEvaluationResult> {
    if (candidate.reason === "scheduled-check") {
      return this.valueAlerts.evaluator.evaluate(candidate);
    }
    if (!this.graphActivity) {
      return Promise.reject(
        new DispatchError({
          message:
            "This process composes no graph-alert vertical, so a sweep candidate cannot be evaluated here. Set BASE_HOST to compose one.",
          retryable: false,
        }),
      );
    }

    return this.graphActivity.evaluateGraphTrigger(candidate);
  }
}
