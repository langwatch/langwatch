import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import {
  type CreateGatewayGuardrailInput,
  GatewayGuardrailEvaluatorInvalidError,
} from "@langwatch/gateway-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";

import type { GatewayGuardrailEvaluatorService } from "./gateway-guardrail-evaluator.service.ts";

type MonitorChoice = Pick<CreateGatewayGuardrailInput, "projectId" | "evaluatorId" | "direction">;

type MonitorChoiceDependencies = {
  evaluators: EvaluatorApi;
  monitors: MonitorApi;
  guardrailEvaluators: GatewayGuardrailEvaluatorService;
};

/**
 * Whether a guardrail made on a monitor can be saved: its evaluator has an enabled guardrail
 * monitor, whose check can read the side of the call the guardrail runs on.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
export class GatewayGuardrailMonitorChoiceService {
  static create(input: MonitorChoiceDependencies): GatewayGuardrailMonitorChoiceService {
    return new GatewayGuardrailMonitorChoiceService(input);
  }

  private constructor(private readonly deps: MonitorChoiceDependencies) {}

  /** @throws GatewayGuardrailEvaluatorInvalidError without an enabled guardrail monitor. */
  async assertRuns(choice: MonitorChoice): Promise<void> {
    const hasMonitor = await this.assertReads(choice);
    if (!hasMonitor) throw new GatewayGuardrailEvaluatorInvalidError();
  }

  /** Whether the evaluator has an enabled guardrail monitor; refuses a side it cannot read. */
  async assertReads({ projectId, evaluatorId, direction }: MonitorChoice): Promise<boolean> {
    const evaluator = await this.deps.evaluators.findById({ id: evaluatorId, projectId });
    if (!evaluator) return false;
    const evaluatorIds = [evaluatorId];
    const [monitor] = await this.deps.monitors.listEnabledGuardrailMonitors({
      projectId,
      evaluatorIds,
    });
    if (!monitor) return false;
    await this.deps.guardrailEvaluators.assertMonitorReads({ evaluator, monitor, direction });
    return true;
  }
}
