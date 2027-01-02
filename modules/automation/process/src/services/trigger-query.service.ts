import type {
  AnalyticsApi,
  LangWatchQLStatementDescription,
  LangWatchQLStatementSaver,
} from "@langwatch/analytics-contract";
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
  type TriggerQueryDescription,
} from "@langwatch/automation-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";

import type { CheckedTriggerQuery, TriggerRepository } from "../repositories/trigger.repository.ts";
import {
  selectsEvaluationId,
  selectsTraceId,
  TRIGGER_MICROBATCH_LIMIT,
} from "../rules/automation-microbatch.rules.ts";
import { withoutReason } from "../rules/trigger-follow-up.rules.ts";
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
  assertMaySwitchOn(input: TriggerSwitchOnInput): Promise<TriggerSwitchOnCheck>;
}

/** The query a switch on was checked with, for its write to hold to; none for one already on. */
export type TriggerSwitchOnCheck = Readonly<{ checked?: CheckedTriggerQuery }>;

/** The stored trigger someone switches on, and who does. */
type TriggerSwitchOnInput = {
  projectId: string;
  triggerId: string;
  saver: LangWatchQLStatementSaver;
};

/**
 * A set saved at once: the stored triggers the set rewrites or removes are left out of the caps,
 * and the value and micro-batch plans already planned for it are counted in.
 */
export type TriggerQueryBatch = Readonly<{
  asideTriggerIds: readonly string[];
  plannedValue: number;
  plannedMicrobatch: number;
}>;

/** The statement to plan; `triggerId` names the trigger an update saves, left out of the caps. */
type TriggerQueryPlanInput = {
  projectId: string;
  query: string;
  monitorId: string | null;
  /** Who saves it, refused what they may not read; null for a copy the platform makes. */
  saver: LangWatchQLStatementSaver | null;
  triggerId?: string | null;
  batch?: TriggerQueryBatch;
};

const NO_BATCH: TriggerQueryBatch = { asideTriggerIds: [], plannedValue: 0, plannedMicrobatch: 0 };

type StatementToDescribe = Parameters<AnalyticsApi["describeLangWatchQLStatement"]>[0];

type TriggerQueryDeps = Readonly<{
  analytics: Pick<AnalyticsApi, "describeLangWatchQLStatement">;
  monitors: Pick<MonitorApi, "findById">;
  triggers: Pick<TriggerRepository, "findAllByProjectId" | "findById">;
  flag: TriggerQueryFlag;
}>;

/** Validates a trigger's statement through analytics and derives its plan. trigger-query.feature */
export class TriggerQueryService implements TriggerQueryPlanner {
  static create(deps: TriggerQueryDeps): TriggerQueryService {
    return new TriggerQueryService(deps);
  }

  private constructor(private readonly deps: TriggerQueryDeps) {}

  /**
   * Parse only, for the editor while the author types: what a save would plan, or why it would
   * be refused. No caps, no monitor lookup, no ClickHouse (follow-up-actions.feature).
   */
  async describe(input: {
    projectId: string;
    query: string;
    monitorId?: string | null;
    saver: LangWatchQLStatementSaver;
  }): Promise<TriggerQueryDescription> {
    const { projectId } = input;
    if (!(await this.deps.flag.isOn(projectId))) {
      return refusedAs({ code: "unavailable", error: new TriggerQueryUnavailableError() });
    }
    const description = await this.describeStatement({
      projectId,
      sql: input.query.trim(),
      saver: input.saver,
      monitorId: input.monitorId ?? null,
    });
    if (!description.valid) return { valid: false, issues: description.issues };
    const derived = deriveTriggerMatchPlan(description);
    if (!derived.ok) {
      const { reason } = derived.refusal;
      const error = new TriggerQueryUnsupportedError({ reason });
      return refusedAs({ code: `unsupported_${reason}`, error });
    }
    const { plan } = derived;
    const [refusal] = findStructuralRefusals({ plan, selections: description.selections });
    if (refusal) return refusedAs(refusal);
    const monitorId = input.monitorId ?? null;
    if (monitorId !== null && !followsUp({ plan, monitorId })) {
      return refusedAs({ code: "monitor_mismatch", error: new TriggerMonitorMismatchError() });
    }
    const selections = description.selections.map(({ text, alias }) => ({ text, alias }));
    return { valid: true, plan, selections };
  }

  async planFor(input: TriggerQueryPlanInput): Promise<TriggerQueryColumns> {
    const { projectId, monitorId } = input;
    if (!(await this.deps.flag.isOn(projectId))) throw new TriggerQueryUnavailableError();
    const query = input.query.trim();
    const description = await this.describeStatement({
      projectId,
      sql: query,
      monitorId,
      ...(input.saver ? { saver: input.saver } : {}),
    });
    if (!description.valid) throw invalidFor(description.issues);
    const derived = deriveTriggerMatchPlan(description);
    if (!derived.ok) throw new TriggerQueryUnsupportedError({ reason: derived.refusal.reason });
    const { plan } = derived;
    const [refusal] = findStructuralRefusals({ plan, selections: description.selections });
    if (refusal) throw refusal.error;
    if (plan.shape === "value") {
      await this.assertValueAlertRoom({
        projectId,
        triggerId: input.triggerId ?? null,
        batch: input.batch ?? NO_BATCH,
      });
    }
    if (runsOnTriggerMicrobatch(plan)) {
      await this.assertMicrobatchRoom({
        projectId,
        triggerId: input.triggerId ?? null,
        batch: input.batch ?? NO_BATCH,
      });
    }
    if (monitorId !== null) await this.assertFollowsUp({ projectId, monitorId, plan });
    return { query, matchPlan: plan, monitorId, triggerKind: triggerKindForShape(plan.shape) };
  }

  /**
   * Refuses to switch on a stored query its own runs would be refused, or one that reads cost
   * whoever switches it on may not see. One already on is left alone, and so is one the platform
   * wrote for a filter, which no saver is checked for.
   */
  async assertMaySwitchOn({
    projectId,
    triggerId,
    saver,
  }: TriggerSwitchOnInput): Promise<TriggerSwitchOnCheck> {
    const stored = await this.deps.triggers.findById({ projectId, triggerId });
    if (!stored || stored.active) return {};
    const checked = { query: stored.query ?? null };
    if (!stored.query || stored.queryMigration) return { checked };
    const description = await this.describeStatement({
      projectId,
      sql: stored.query,
      saver,
      isBackgroundRun: true,
      monitorId: stored.monitorId ?? null,
    });
    if (!description.valid) throw invalidFor(description.issues);
    return { checked };
  }

  /** A follow-up's dataset statement is also read without its reason, as its rows are. */
  private async describeStatement({
    monitorId,
    ...statement
  }: StatementToDescribe & { monitorId: string | null }): Promise<LangWatchQLStatementDescription> {
    const { analytics } = this.deps;
    const description = await analytics.describeLangWatchQLStatement(statement);
    if (description.valid || monitorId === null) return description;
    const sql = withoutReason(statement.sql);
    if (sql === statement.sql) return description;
    const less = await analytics.describeLangWatchQLStatement({ ...statement, sql });
    return less.valid ? less : description;
  }

  /** At most TRIGGER_MICROBATCH_LIMIT micro-batch triggers per project, the one saved aside. */
  private async assertMicrobatchRoom(input: {
    projectId: string;
    triggerId: string | null;
    batch: TriggerQueryBatch;
  }): Promise<void> {
    const triggers = await this.deps.triggers.findAllByProjectId({ projectId: input.projectId });
    const others = triggers.filter(
      (trigger) =>
        trigger.id !== input.triggerId &&
        !input.batch.asideTriggerIds.includes(trigger.id) &&
        trigger.query != null &&
        trigger.matchPlan != null &&
        runsOnTriggerMicrobatch(trigger.matchPlan),
    );
    if (others.length + input.batch.plannedMicrobatch >= TRIGGER_MICROBATCH_LIMIT) {
      throw new TriggerMicrobatchLimitError({ limit: TRIGGER_MICROBATCH_LIMIT });
    }
  }

  /** At most VALUE_ALERT_PROJECT_LIMIT value alerts per project, the one saved aside. */
  private async assertValueAlertRoom(input: {
    projectId: string;
    triggerId: string | null;
    batch: TriggerQueryBatch;
  }): Promise<void> {
    const triggers = await this.deps.triggers.findAllByProjectId({ projectId: input.projectId });
    const others = triggers.filter(
      (trigger) =>
        trigger.id !== input.triggerId &&
        !input.batch.asideTriggerIds.includes(trigger.id) &&
        !trigger.deleted &&
        trigger.query != null &&
        trigger.matchPlan?.shape === "value",
    );
    if (others.length + input.batch.plannedValue >= VALUE_ALERT_PROJECT_LIMIT) {
      throw new TriggerValueAlertLimitError({ limit: VALUE_ALERT_PROJECT_LIMIT });
    }
  }

  private async assertFollowsUp(input: {
    projectId: string;
    monitorId: string;
    plan: TriggerMatchPlan;
  }): Promise<void> {
    const { projectId, monitorId, plan } = input;
    if (!followsUp({ plan, monitorId })) throw new TriggerMonitorMismatchError();
    const monitor = await this.deps.monitors.findById({ projectId, id: monitorId });
    if (!monitor) throw new TriggerMonitorNotFoundError();
  }
}

/** Whether the plan reads evaluations and names this evaluation by its EvaluatorId. */
function followsUp({ plan, monitorId }: { plan: TriggerMatchPlan; monitorId: string }): boolean {
  return plan.subject === "evaluations" && triggerPlanEvaluatorIds(plan).includes(monitorId);
}

/** What the statement itself is refused for, in order: the same for a description and a save. */
function findStructuralRefusals({
  plan,
  selections,
}: {
  plan: TriggerMatchPlan;
  selections: readonly { text: string; alias: string | null }[];
}): { code: string; error: Error }[] {
  const microbatch = runsOnTriggerMicrobatch(plan);
  const refusals: { code: string; error: Error }[] = [];
  if (microbatch && !selectsTraceId(selections)) {
    const error = new TriggerQueryUnsupportedError({ reason: "trace_id" });
    refusals.push({ code: "unsupported_trace_id", error });
  }
  if (microbatch && plan.subject === "evaluations" && !selectsEvaluationId(selections)) {
    const error = new TriggerQueryUnsupportedError({ reason: "evaluation_id" });
    refusals.push({ code: "unsupported_evaluation_id", error });
  }
  if (plan.shape === "rows" && plan.subject === "traces" && !triggerPlanHasCondition(plan)) {
    refusals.push({ code: "filters_required", error: new TriggerFiltersRequiredError() });
  }
  return refusals;
}

/** The save's refusal of a statement analytics did not accept. */
function invalidFor(
  issues: readonly { code: string; message: string }[],
): TriggerQueryInvalidError {
  const [issue] = issues;
  return new TriggerQueryInvalidError({
    issue: issue?.code ?? "INVALID",
    message: issue?.message ?? "the statement was refused",
  });
}

/** A description refused for one issue, worded as the save's own refusal would be. */
function refusedAs({ code, error }: { code: string; error: Error }): TriggerQueryDescription {
  return { valid: false, issues: [{ code, message: error.message }] };
}
