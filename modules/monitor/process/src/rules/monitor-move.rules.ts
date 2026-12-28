/**
 * Pure rules of the upgrade's move onto queries: what a later write does to a moved query, and
 * whether a derived plan is the one the move writes (ADR-274).
 * @see modules/monitor/specs/monitor-move-to-queries.feature
 */
import { isDeepStrictEqual } from "node:util";

import type { Evaluator } from "@langwatch/evaluator-contract";
import {
  MONITOR_MATCH_PLAN_VERSION,
  movedQueryOf,
  preconditionsToStore,
  queryRunsAsPreconditions,
  sameMonitorEndRule,
  storedMonitorLevel,
  type Monitor,
  type MonitorEndRule,
  type MonitorLevelInput,
  type MonitorMatchPlan,
  type MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import { fromDate, type Instant } from "@langwatch/time";

type MovedQueryFields = Pick<Monitor, "level" | "executionMode" | "preconditions"> &
  Partial<Pick<Monitor, "query" | "dailyCapUsd" | "endRule" | "schedule" | "threadIdleTimeout">>;

/**
 * Whether a write leaves a moved query behind that no longer is the mapping of what it judges:
 * the write sends no query and changes the level, execution mode, preconditions or idle timeout
 * so they map to another statement or end rule, or to nothing. The query is then cleared.
 */
export function clearsMovedQuery(input: {
  existing: (Pick<Monitor, "level"> & Partial<MovedQueryFields>) | undefined;
  write: Readonly<{
    query?: string | null | undefined;
    level?: MonitorLevelInput | undefined;
    executionMode?: Monitor["executionMode"] | undefined;
    preconditions?: unknown;
    threadIdleTimeout?: number | null | undefined;
  }>;
}): boolean {
  const { write, existing } = input;
  if (write.query !== undefined || !existing || !readsMovedFields(existing)) return false;
  if (!queryRunsAsPreconditions(existing)) return false;
  const after = {
    level: write.level === undefined ? existing.level : storedMonitorLevel(write.level),
    executionMode: write.executionMode ?? existing.executionMode,
    preconditions: write.preconditions === undefined ? existing.preconditions : write.preconditions,
    threadIdleTimeout:
      write.threadIdleTimeout === undefined
        ? (existing.threadIdleTimeout ?? null)
        : write.threadIdleTimeout,
  };
  if (isDeepStrictEqual(after, pickMoved(existing))) return false;
  const moved = movedQueryOf(after);
  return !(
    moved.kind === "mapped" &&
    moved.query === existing.query &&
    sameMonitorEndRule(moved.endRule, existing.endRule)
  );
}

type QueryFieldsAfter = Partial<
  Pick<Monitor, "query" | "endRule" | "schedule" | "dailyCapUsd" | "threadIdleTimeout">
>;

/**
 * The preconditions a write stores, from the monitor as it stands afterwards: with the query-only
 * mark when its query is not the move's mapping, so the old path judges nothing (ADR-274).
 */
export function storedPreconditionsOf<P extends Monitor["preconditions"]>(input: {
  input: Readonly<{
    level?: MonitorLevelInput | undefined;
    executionMode: Monitor["executionMode"];
    preconditions: P;
    threadIdleTimeout?: number | null | undefined;
  }>;
  columns: QueryFieldsAfter;
  existing: (Pick<Monitor, "level"> & QueryFieldsAfter) | undefined;
}): P {
  const { input: write, columns, existing } = input;
  const after = <K extends keyof QueryFieldsAfter>(key: K) =>
    columns[key] !== undefined ? columns[key] : existing?.[key];
  return preconditionsToStore({
    level:
      write.level === undefined ? (existing?.level ?? "trace") : storedMonitorLevel(write.level),
    executionMode: write.executionMode,
    preconditions: write.preconditions,
    threadIdleTimeout:
      write.threadIdleTimeout === undefined ? after("threadIdleTimeout") : write.threadIdleTimeout,
    query: after("query"),
    endRule: after("endRule"),
    schedule: after("schedule"),
    dailyCapUsd: after("dailyCapUsd"),
  }) as P;
}

/** The row a write holds to: its query, which the upgrade's move sets, and its revision. */
export function monitorReadOf(monitor: Pick<Monitor, "query" | "updatedAt">): {
  query: string | null;
  revision: Instant;
} {
  return { query: monitor.query ?? null, revision: fromDate(monitor.updatedAt) };
}

/** Whether a write leaves a setting the query-only mark is derived from as the row holds it. */
export function keepsMarkedSettings({
  input,
  columns,
}: {
  input: Readonly<{
    level?: MonitorLevelInput | undefined;
    threadIdleTimeout?: number | null | undefined;
  }>;
  columns: QueryFieldsAfter;
}): boolean {
  return [
    input.level,
    input.threadIdleTimeout ?? columns.threadIdleTimeout,
    columns.query,
    columns.endRule,
    columns.schedule,
    columns.dailyCapUsd,
  ].includes(undefined);
}

function pickMoved({ level, executionMode, preconditions, threadIdleTimeout }: MovedQueryFields) {
  return { level, executionMode, preconditions, threadIdleTimeout: threadIdleTimeout ?? null };
}

/** Whether the caller read every stored field the mapping reads. */
function readsMovedFields<T extends Pick<Monitor, "level"> & Partial<MovedQueryFields>>(
  existing: T,
): existing is T & MovedQueryFields {
  return existing.executionMode !== undefined && existing.preconditions !== undefined;
}

/**
 * Whether a derived plan is the one the move writes: at trace level a streaming plan that holds
 * for every arriving trace, at conversation level a plan that judges each end of the given rule.
 * Neither has a condition, variable or dependency, so the monitor's own mappings build the data.
 */
export function isMovedPlan(input: {
  plan: MonitorMatchPlan | null | undefined;
  endRule: MonitorEndRule | null;
}): boolean {
  const { plan, endRule } = input;
  if (!plan || plan.version !== MONITOR_MATCH_PLAN_VERSION) return false;
  const bare = plan.conditions.length === 0 && plan.variables.length === 0;
  if (!bare || plan.dependsOn.length > 0) return false;
  if (endRule === null) return plan.mode === "streaming" && plan.end === null;
  return (
    plan.mode === "conversation_end" &&
    plan.end !== null &&
    plan.end.onEndedAttribute === endRule.onEndedAttribute &&
    plan.end.quietMinutes === endRule.quietMinutes &&
    plan.end.conditions.length === 0
  );
}

/** By evaluator id, the parameters of the monitors that run it, for its engine move. */
export function monitorParametersOf(
  monitors: readonly MonitorWithEvaluator[],
): Record<string, unknown[]> {
  const parameters: Record<string, unknown[]> = {};
  for (const monitor of monitors) {
    if (monitor.evaluatorId) (parameters[monitor.evaluatorId] ??= []).push(monitor.parameters);
  }
  return parameters;
}

/** The evaluator type a version's config names, else the check type the monitor has. */
export function evaluatorTypeOr(input: { version: Evaluator; fallback: string }): string {
  const { config } = input.version;
  if (config === null || typeof config !== "object" || Array.isArray(config)) return input.fallback;
  const type = (config as Record<string, unknown>)["evaluatorType"];
  return typeof type === "string" && type.length > 0 ? type : input.fallback;
}
