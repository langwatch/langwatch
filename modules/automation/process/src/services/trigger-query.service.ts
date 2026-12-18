import type { AnalyticsApi } from "@langwatch/analytics-contract";
import {
  deriveTriggerMatchPlan,
  triggerKindForShape,
  triggerPlanEvaluatorIds,
  triggerPlanHasCondition,
  TriggerFiltersRequiredError,
  TriggerMonitorMismatchError,
  TriggerMonitorNotFoundError,
  TriggerQueryInvalidError,
  TriggerQueryUnavailableError,
  TriggerQueryUnsupportedError,
  type TriggerKind,
  type TriggerMatchPlan,
} from "@langwatch/automation-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";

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
  planFor(input: {
    projectId: string;
    query: string;
    monitorId: string | null;
  }): Promise<TriggerQueryColumns>;
}

type TriggerQueryDeps = Readonly<{
  analytics: Pick<AnalyticsApi, "describeLangWatchQLStatement">;
  monitors: Pick<MonitorApi, "findById">;
  flag: TriggerQueryFlag;
}>;

/** Validates a trigger's statement through analytics and derives its plan (spec: trigger-query.feature). */
export class TriggerQueryService implements TriggerQueryPlanner {
  static create(deps: TriggerQueryDeps): TriggerQueryService {
    return new TriggerQueryService(deps);
  }

  private constructor(private readonly deps: TriggerQueryDeps) {}

  async planFor(input: {
    projectId: string;
    query: string;
    monitorId: string | null;
  }): Promise<TriggerQueryColumns> {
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
    if (plan.shape === "value") throw new TriggerQueryUnsupportedError({ reason: "value" });
    if (plan.needsClickHouse) throw new TriggerQueryUnsupportedError({ reason: "microbatch" });
    if (plan.subject === "traces" && !triggerPlanHasCondition(plan)) {
      throw new TriggerFiltersRequiredError();
    }
    if (monitorId !== null) await this.assertFollowsUp({ projectId, monitorId, plan });
    return { query, matchPlan: plan, monitorId, triggerKind: triggerKindForShape(plan.shape) };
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
