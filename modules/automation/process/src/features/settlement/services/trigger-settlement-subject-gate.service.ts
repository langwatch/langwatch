import type { EvaluationSkipCode, TriggerSummary } from "@langwatch/automation-contract";
import { createLogger } from "@langwatch/observability";

import type { TriggerMonitorGateService } from "../../../services/trigger-monitor-gate.service.ts";

const logger = createLogger("langwatch:automation:settlement-subject-gate");

/**
 * Rechecks at send time that the online evaluation a trigger follows up on still exists and runs:
 * a match recorded before it was deleted or paused sends nothing (trigger-follow-up-lifecycle).
 */
export class TriggerSettlementSubjectGateService {
  static create(deps: {
    monitorGate: Pick<TriggerMonitorGateService, "classify">;
  }): TriggerSettlementSubjectGateService {
    return new TriggerSettlementSubjectGateService(deps);
  }

  private constructor(
    private readonly deps: Readonly<{ monitorGate: Pick<TriggerMonitorGateService, "classify"> }>,
  ) {}

  /** Why the send is skipped, or nothing when the trigger follows up on a running evaluation. */
  async classifySkip(input: {
    projectId: string;
    trigger: Pick<TriggerSummary, "id" | "monitorId">;
    intent: "notify" | "persist";
  }): Promise<EvaluationSkipCode | undefined> {
    const { projectId, trigger } = input;
    if (!trigger.monitorId) return undefined;
    const states = await this.deps.monitorGate.classify({ projectId, triggers: [trigger] });
    const state = states.get(trigger.id);
    let skipCode: EvaluationSkipCode | undefined;
    if (state === "missing") skipCode = "subject_missing";
    if (state === "paused") skipCode = "evaluation_paused";
    if (skipCode) {
      logger.info(
        {
          projectId,
          triggerId: trigger.id,
          monitorId: trigger.monitorId,
          skipCode,
          intent: input.intent,
        },
        "Settlement skipped: the online evaluation this automation follows up on is gone or paused",
      );
    }
    return skipCode;
  }
}
