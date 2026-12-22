/**
 * Pure rules of the upgrade's move onto queries: what a monitor's move does, and what a later
 * write does to a moved query. ADR in dev/docs/adr (online evaluations move to engines).
 * @see modules/monitor/specs/monitor-move-to-queries.feature
 */
import { isDeepStrictEqual } from "node:util";

import {
  MONITOR_MATCH_PLAN_VERSION,
  movedQueryOf,
  queryRunsAsPreconditions,
  storedMonitorLevel,
  type Monitor,
  type MonitorLevelInput,
  type MonitorMatchPlan,
} from "@langwatch/monitor-contract";

type MovedQueryFields = Pick<Monitor, "level" | "executionMode" | "preconditions"> &
  Partial<Pick<Monitor, "query" | "dailyCapUsd" | "endRule" | "schedule">>;

/**
 * Whether a write leaves a moved query behind that no longer is its preconditions' mapping: the
 * write sends no query and changes the level, the execution mode or the preconditions so they
 * map to something else, or to nothing. The query is then cleared, back to the preconditions.
 */
export function clearsMovedQuery(input: {
  existing: (Pick<Monitor, "level"> & Partial<MovedQueryFields>) | undefined;
  write: Readonly<{
    query?: string | null | undefined;
    level?: MonitorLevelInput | undefined;
    executionMode?: Monitor["executionMode"] | undefined;
    preconditions?: unknown;
  }>;
}): boolean {
  const { write, existing } = input;
  if (write.query !== undefined || !existing || !readsMovedFields(existing)) return false;
  if (!queryRunsAsPreconditions(existing)) return false;
  const after = {
    level: write.level === undefined ? existing.level : storedMonitorLevel(write.level),
    executionMode: write.executionMode ?? existing.executionMode,
    preconditions: write.preconditions === undefined ? existing.preconditions : write.preconditions,
  };
  if (isDeepStrictEqual(after, pickMoved(existing))) return false;
  const moved = movedQueryOf(after);
  return !(moved.kind === "mapped" && moved.query === existing.query);
}

function pickMoved({ level, executionMode, preconditions }: MovedQueryFields) {
  return { level, executionMode, preconditions };
}

/** Whether the caller read every stored field the mapping reads. */
function readsMovedFields<T extends Pick<Monitor, "level"> & Partial<MovedQueryFields>>(
  existing: T,
): existing is T & MovedQueryFields {
  return existing.executionMode !== undefined && existing.preconditions !== undefined;
}

/** Whether a derived plan judges what empty preconditions judge on the arriving trace. */
export function isEveryTracePlan(plan: MonitorMatchPlan | null | undefined): boolean {
  return (
    !!plan &&
    plan.version === MONITOR_MATCH_PLAN_VERSION &&
    plan.mode === "streaming" &&
    plan.conditions.length === 0 &&
    plan.variables.length === 0 &&
    plan.dependsOn.length === 0 &&
    plan.end === null
  );
}
