/**
 * Decides what each guardrail of a check runs and what its evaluator reads of the call: its own
 * evaluator at its label, or, on one made on a monitor, what that monitor says (ADR-282).
 */

import { PII_DETECTION_EVALUATOR } from "@langwatch/evaluator-contract";
import type { GuardrailWireDirection } from "@langwatch/gateway-contract";
import type { EnabledGuardrailMonitor, MonitorApi } from "@langwatch/monitor-contract";

import type { GatewayGuardrailCheckRow } from "../repositories/gateway-guardrail.repository.ts";
import {
  type GuardrailCheckContent,
  guardrailCallTextOf,
  guardrailEvaluatorDataOf,
} from "../rules/gateway-guardrail-variables.rules.ts";
import type {
  GatewayGuardrailEvaluatorService,
  GuardrailEvaluatorRun,
} from "./gateway-guardrail-evaluator.service.ts";

/** What one guardrail runs, over what data, and the id its cost is recorded under. */
export type RunnableGuardrailPlan = {
  kind: "runs";
  run: GuardrailEvaluatorRun;
  data: { input: string; output: string };
  mappings: unknown;
  referenceId: string;
};
export type GuardrailPlan = RunnableGuardrailPlan | { kind: "refused"; reason: string };

/** A guardrail made on a monitor whose evaluator has no enabled guardrail monitor any more. */
const NO_GUARDRAIL_MONITOR: GuardrailPlan = {
  kind: "refused",
  reason: "guardrail evaluator is not enabled for guardrail execution",
};

type GuardrailPlanDependencies = {
  monitors: MonitorApi;
  guardrailEvaluators: Pick<GatewayGuardrailEvaluatorService, "readForCheck">;
};

export class GatewayGuardrailPlanService {
  private readonly monitors: MonitorApi;
  private readonly guardrailEvaluators: GuardrailPlanDependencies["guardrailEvaluators"];

  private constructor({ monitors, guardrailEvaluators }: GuardrailPlanDependencies) {
    this.monitors = monitors;
    this.guardrailEvaluators = guardrailEvaluators;
  }

  static create(input: GuardrailPlanDependencies): GatewayGuardrailPlanService {
    return new GatewayGuardrailPlanService(input);
  }

  /** What each guardrail runs and reads; one that cannot run fails by its failure mode. */
  async plansFor({
    projectId,
    guardrails,
    direction,
    content,
  }: {
    projectId: string;
    guardrails: GatewayGuardrailCheckRow[];
    direction: GuardrailWireDirection;
    content: GuardrailCheckContent | undefined;
  }): Promise<{ guardrail: GatewayGuardrailCheckRow; plan: GuardrailPlan }[]> {
    const onMonitors = guardrails.filter((guardrail) => guardrail.usesMonitor);
    const monitors =
      onMonitors.length === 0
        ? new Map<string, EnabledGuardrailMonitor>()
        : await this.guardrailMonitors({
            projectId,
            evaluatorIds: onMonitors.map((guardrail) => guardrail.evaluatorId),
          });
    // PII detection counts findings in any order; tools first repeat its pieces (ADR-213 v3).
    const callFor = ({ checkType, readsRequest }: { checkType: string; readsRequest: boolean }) =>
      guardrailCallTextOf({
        direction,
        content,
        toolsFirst: checkType === PII_DETECTION_EVALUATOR,
        readsRequest,
      });

    return Promise.all(
      guardrails.map(async (guardrail) => {
        if (guardrail.usesMonitor) {
          const monitor = monitors.get(guardrail.evaluatorId);
          if (!monitor) return { guardrail, plan: NO_GUARDRAIL_MONITOR };
          const data = callFor({ checkType: monitor.checkType, readsRequest: false });
          return { guardrail, plan: monitorPlanOf({ monitor, data }) };
        }
        const reading = await this.guardrailEvaluators.readForCheck({
          projectId,
          evaluatorId: guardrail.evaluatorId,
          label: guardrail.evaluatorLabel,
        });
        if (reading.kind === "refused") return { guardrail, plan: reading };
        const { checkType } = reading.run;
        const read = guardrailEvaluatorDataOf({
          checkType,
          variables: guardrail.variables,
          call: callFor({ checkType, readsRequest: direction === "response" }),
        });
        // The guardrail itself is what a run without a monitor is recorded under.
        return { guardrail, plan: { ...reading, ...read, referenceId: guardrail.id } };
      }),
    );
  }

  private async guardrailMonitors({
    projectId,
    evaluatorIds,
  }: {
    projectId: string;
    evaluatorIds: string[];
  }): Promise<Map<string, EnabledGuardrailMonitor>> {
    const monitors = await this.monitors.listEnabledGuardrailMonitors({
      projectId,
      evaluatorIds,
    });
    const byEvaluator = new Map<string, EnabledGuardrailMonitor>();
    for (const monitor of monitors) {
      if (!byEvaluator.has(monitor.evaluatorId)) {
        byEvaluator.set(monitor.evaluatorId, monitor);
      }
    }

    return byEvaluator;
  }
}

function monitorPlanOf({
  monitor,
  data,
}: {
  monitor: EnabledGuardrailMonitor;
  data: { input: string; output: string };
}): RunnableGuardrailPlan {
  return {
    kind: "runs",
    run: {
      evaluatorId: monitor.evaluatorId,
      checkType: monitor.checkType,
      settings: (monitor.parameters ?? {}) as Record<string, unknown>,
      workflowId: monitor.workflowId ?? null,
      evaluatorVersion: monitor.evaluatorVersion ?? null,
      verdictEngine: monitor.verdictEngine ?? null,
    },
    data,
    mappings: monitor.mappings,
    referenceId: monitor.id,
  };
}
