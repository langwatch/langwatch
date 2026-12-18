import type { AnalyticsApi } from "@langwatch/analytics-contract";
import {
  deriveTriggerMatchPlan,
  triggerKindForShape,
  triggerPlanEvaluatorIds,
  triggerPlanHasCondition,
  TriggerFiltersRequiredError,
  TriggerMicrobatchLimitError,
  TriggerMonitorMismatchError,
  TriggerMonitorNotFoundError,
  TriggerQueryInvalidError,
  TriggerQueryUnavailableError,
  TriggerQueryUnsupportedError,
  TriggerValueAlertLimitError,
  VALUE_ALERT_PROJECT_LIMIT,
  type TriggerKind,
  type TriggerMatchPlan,
} from "@langwatch/automation-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";

import type { TriggerRepository } from "../repositories/trigger.repository.ts";
import { selectsTraceId, TRIGGER_MICROBATCH_LIMIT } from "../rules/automation-microbatch.rules.ts";
import { runsOnTriggerMicrobatch } from "../rules/trigger-match-path.rules.ts";
import type { TriggerQueryFlag } from "./trigger-query-flag.service.ts";

/** The columns a write with a query stores. */
export type TriggerQueryColumns = Readonly<{
  query: string;
  matchPlan: TriggerMatchPlan;
  monitorId: string | null;
  triggerKind: Extract<TriggerKind, "AUTOMATION" | "ALERT">;
}>;

/** What a save asks of the query: read it, plan it, refuse what no runtime matches by yet. */
export interface TriggerQueryPlanner {
  planFor(input: TriggerQueryPlanInput): Promise<TriggerQueryColumns>;
}

/** The statement to plan; `triggerId` names the trigger an update saves, left out of the caps. */
type TriggerQueryPlanInput = {
  projectId: string;
  query: string;
  monitorId: string | null;
  triggerId?: string | null;
};

type TriggerQueryDeps = Readonly<{
  analytics: Pick<AnalyticsApi, "describeLangWatchQLStatement">;
  monitors: Pick<MonitorApi, "findById">;
  triggers: Pick<TriggerRepository, "findAllByProjectId">;
  flag: TriggerQueryFlag;
}>;

/** Validates a trigger's statement through analytics and derives its plan (trigger-query.feature). */
export class TriggerQueryService implements TriggerQueryPlanner {
  static create(deps: TriggerQueryDeps): TriggerQueryService {
    return new TriggerQueryService(deps);
  }

  private constructor(private readonly deps: TriggerQueryDeps) {}

  async planFor(input: TriggerQueryPlanInput): Promise<TriggerQueryColumns> {
    const { projectId, monitorId } = input;
    if (!(await this.deps.flag.isOn(projectId))) throw new TriggerQueryUnavailableError();
    const query = input.query.trim();
    const description = await this.deps.analytics.describeLangWatchQLStatement({
      projectId,
      sql: query,
    });
    if (!description.valid) {
      const [issue] = description.issues;
      throw new TriggerQueryInvalidError({
        issue: issue?.code ?? "INVALID",
        message: issue?.message ?? "the statement was refused",
      });
    }
    const derived = deriveTriggerMatchPlan(description);
    if (!derived.ok) throw new TriggerQueryUnsupportedError({ reason: derived.refusal.reason });
    const { plan } = derived;
    if (plan.shape === "value") {
      await this.assertValueAlertRoom({ projectId, triggerId: input.triggerId ?? null });
    }
    if (runsOnTriggerMicrobatch(plan)) {
      if (!selectsTraceId(description.selections)) {
        throw new TriggerQueryUnsupportedError({ reason: "trace_id" });
      }
      await this.assertMicrobatchRoom({ projectId, triggerId: input.triggerId ?? null });
    }
    if (plan.shape === "rows" && plan.subject === "traces" && !triggerPlanHasCondition(plan)) {
      throw new TriggerFiltersRequiredError();
    }
    if (monitorId !== null) await this.assertFollowsUp({ projectId, monitorId, plan });
    return { query, matchPlan: plan, monitorId, triggerKind: triggerKindForShape(plan.shape) };
  }

  /** At most TRIGGER_MICROBATCH_LIMIT micro-batch triggers per project, the one saved aside. */
  private async assertMicrobatchRoom(input: {
    projectId: string;
    triggerId: string | null;
  }): Promise<void> {
    const triggers = await this.deps.triggers.findAllByProjectId({ projectId: input.projectId });
    const others = triggers.filter(
      (trigger) =>
        trigger.id !== input.triggerId &&
        trigger.query != null &&
        trigger.matchPlan != null &&
        runsOnTriggerMicrobatch(trigger.matchPlan),
    );
    if (others.length >= TRIGGER_MICROBATCH_LIMIT) {
      throw new TriggerMicrobatchLimitError({ limit: TRIGGER_MICROBATCH_LIMIT });
    }
  }

  /** At most VALUE_ALERT_PROJECT_LIMIT value alerts per project, the one saved aside. */
  private async assertValueAlertRoom(input: {
    projectId: string;
    triggerId: string | null;
  }): Promise<void> {
    const triggers = await this.deps.triggers.findAllByProjectId({ projectId: input.projectId });
    const others = triggers.filter(
      (trigger) =>
        trigger.id !== input.triggerId &&
        !trigger.deleted &&
        trigger.query != null &&
        trigger.matchPlan?.shape === "value",
    );
    if (others.length >= VALUE_ALERT_PROJECT_LIMIT) {
      throw new TriggerValueAlertLimitError({ limit: VALUE_ALERT_PROJECT_LIMIT });
    }
  }

  private async assertFollowsUp(input: {
    projectId: string;
    monitorId: string;
    plan: TriggerMatchPlan;
  }): Promise<void> {
    const { projectId, monitorId, plan } = input;
    if (plan.subject !== "evaluations" || !triggerPlanEvaluatorIds(plan).includes(monitorId)) {
      throw new TriggerMonitorMismatchError();
    }
    const monitor = await this.deps.monitors.findById({ projectId, id: monitorId });
    if (!monitor) throw new TriggerMonitorNotFoundError();
  }
}
