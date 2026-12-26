/**
 * Decides what each guardrail of a check runs and what its evaluator reads of the call: its own
 * evaluator at its label, or, on one made on a monitor, what that monitor says (ADR-285).
 */

import type { EvaluationApi } from "@langwatch/evaluation-contract";
import { PII_DETECTION_EVALUATOR } from "@langwatch/evaluator-contract";
import type { GuardrailWireDirection } from "@langwatch/gateway-contract";
import type { EnabledGuardrailMonitor, MonitorApi } from "@langwatch/monitor-contract";

import type { GatewayGuardrailCheckRow } from "../repositories/gateway-guardrail.repository.ts";
import {
  type GuardrailCheckContent,
  type GuardrailEvaluatorData,
  guardrailCallTextOf,
  guardrailEvaluatorDataOf,
  guardrailReadsRequest,
  GUARDRAIL_STORED_DIRECTION,
} from "../rules/gateway-guardrail-variables.rules.ts";
import type {
  GatewayGuardrailEvaluatorService,
  GuardrailEvaluatorRun,
} from "./gateway-guardrail-evaluator.service.ts";

/** What one guardrail runs, over what data, and the id its cost is recorded under. */
export type RunnableGuardrailPlan = {
  kind: "runs";
  run: GuardrailEvaluatorRun;
  data: GuardrailEvaluatorData;
  mappings: unknown;
  referenceId: string;
};
export type GuardrailPlan =
  | RunnableGuardrailPlan
  | { kind: "refused"; reason: string }
  /** PII detection whose guardrail monitors are all switched off: it lets the call through. */
  | { kind: "switched_off" };

/** A guardrail made on a monitor whose evaluator has no enabled guardrail monitor any more. */
const NO_GUARDRAIL_MONITOR: GuardrailPlan = {
  kind: "refused",
  reason: "guardrail evaluator is not enabled for guardrail execution",
};

/** A reply check that reads the request, sent without it: an empty text is never judged for it. */
const NO_REQUEST: GuardrailPlan = {
  kind: "refused",
  reason: "guardrail evaluator reads the request, which the gateway did not send",
};

type GuardrailPlanDependencies = {
  monitors: MonitorApi;
  evaluations: Pick<EvaluationApi, "isPiiGuardrailSwitchedOff">;
  guardrailEvaluators: Pick<GatewayGuardrailEvaluatorService, "readForCheck">;
};

export class GatewayGuardrailPlanService {
  private readonly monitors: MonitorApi;
  private readonly evaluations: GuardrailPlanDependencies["evaluations"];
  private readonly guardrailEvaluators: GuardrailPlanDependencies["guardrailEvaluators"];

  private constructor({ monitors, evaluations, guardrailEvaluators }: GuardrailPlanDependencies) {
    this.monitors = monitors;
    this.evaluations = evaluations;
    this.guardrailEvaluators = guardrailEvaluators;
  }

  static create(input: GuardrailPlanDependencies): GatewayGuardrailPlanService {
    return new GatewayGuardrailPlanService(input);
  }

  /**
   * What each guardrail runs and reads. Every plan settles on its own, so one evaluator that is
   * slow to read or cannot be read leaves the other guardrails running.
   */
  plansFor({
    projectId,
    guardrails,
    direction,
    content,
  }: {
    projectId: string;
    guardrails: GatewayGuardrailCheckRow[];
    direction: GuardrailWireDirection;
    content: GuardrailCheckContent | undefined;
  }): { guardrail: GatewayGuardrailCheckRow; plan: Promise<GuardrailPlan> }[] {
    const onMonitors = guardrails.filter((guardrail) => guardrail.usesMonitor);
    const monitors =
      onMonitors.length === 0
        ? Promise.resolve(new Map<string, EnabledGuardrailMonitor>())
        : this.guardrailMonitors({
            projectId,
            evaluatorIds: onMonitors.map((guardrail) => guardrail.evaluatorId),
          });

    return guardrails.map((guardrail) => ({
      guardrail,
      plan: guardrail.usesMonitor
        ? monitors.then((found) => {
            const monitor = found.get(guardrail.evaluatorId);
            return monitor
              ? monitorPlanOf({ monitor, direction, content })
              : this.withoutMonitor({ projectId, evaluatorId: guardrail.evaluatorId });
          })
        : this.evaluatorPlanOf({ projectId, guardrail, direction, content }),
    }));
  }

  private async evaluatorPlanOf({
    projectId,
    guardrail,
    direction,
    content,
  }: {
    projectId: string;
    guardrail: GatewayGuardrailCheckRow;
    direction: GuardrailWireDirection;
    content: GuardrailCheckContent | undefined;
  }): Promise<GuardrailPlan> {
    const { evaluatorId, evaluatorLabel, variables } = guardrail;
    const storedDirection = GUARDRAIL_STORED_DIRECTION[direction];
    const reading = await this.guardrailEvaluators.readForCheck({
      projectId,
      evaluatorId,
      label: evaluatorLabel,
      direction: storedDirection,
      variables,
    });
    if (reading.kind === "refused") return reading;

    const readsRequest = guardrailReadsRequest({
      direction: storedDirection,
      usesMonitor: false,
      variables,
    });
    if (readsRequest && (content?.messages ?? null) === null) return NO_REQUEST;

    const { checkType } = reading.run;
    const read = guardrailEvaluatorDataOf({
      checkType,
      variables,
      call: callTextFor({ checkType, direction, content, readsRequest }),
    });
    // The guardrail itself is what a run without a monitor is recorded under.
    return { ...reading, ...read, referenceId: guardrail.id };
  }

  /** Without an enabled monitor: PII detection that is switched off, or a monitor that is gone. */
  private async withoutMonitor(input: {
    projectId: string;
    evaluatorId: string;
  }): Promise<GuardrailPlan> {
    const isSwitchedOff = await this.evaluations.isPiiGuardrailSwitchedOff(input);
    return isSwitchedOff ? { kind: "switched_off" } : NO_GUARDRAIL_MONITOR;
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

/** PII detection counts findings in any order; tools first repeat its pieces (ADR-213 v3). */
function callTextFor({
  checkType,
  ...call
}: {
  checkType: string;
  direction: GuardrailWireDirection;
  content: GuardrailCheckContent | undefined;
  readsRequest: boolean;
}): { input: string; output: string } {
  return guardrailCallTextOf({ ...call, toolsFirst: checkType === PII_DETECTION_EVALUATOR });
}

function monitorPlanOf({
  monitor,
  direction,
  content,
}: {
  monitor: EnabledGuardrailMonitor;
  direction: GuardrailWireDirection;
  content: GuardrailCheckContent | undefined;
}): GuardrailPlan {
  const { checkType } = monitor;
  return {
    kind: "runs",
    run: {
      evaluatorId: monitor.evaluatorId,
      checkType,
      settings: (monitor.parameters ?? {}) as Record<string, unknown>,
      workflowId: monitor.workflowId ?? null,
      evaluatorVersion: monitor.evaluatorVersion ?? null,
      verdictEngine: monitor.verdictEngine ?? null,
    },
    data: callTextFor({ checkType, direction, content, readsRequest: false }),
    mappings: monitor.mappings,
    referenceId: monitor.id,
  };
}
