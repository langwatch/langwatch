/**
 * Whether a bounded read of a view stops at the window, or why its catalog entry says it may not:
 * the rule every catalog view passes, so none ships reading its whole history unremarked.
 * @see specs/lwql/dedup-floor.feature
 * @see modules/analytics/adrs/006-stock-widget-views-latest-in-order.md
 */

import type { LangWatchQLViewDefinition } from "../services/langwatch-ql-catalog-shapes.service.ts";
import { hasFlooredTwin } from "./lwql-dedup-floor.rules.ts";
import {
  type LangWatchQLHistoryBoundClause,
  type LangWatchQLHistoryExemption,
  LWQL_DEFAULT_DEDUP_STRATEGY,
  LWQL_HISTORY_BOUND_CLAUSES,
  LWQL_HISTORY_DEBT_ISSUE,
} from "./lwql-view-dedup-shape.rules.ts";

/** A view's exemption, its own or its class's, and the clauses of the rule it breaks. */
export type LangWatchQLHistoryBound = {
  readonly exemption?: LangWatchQLHistoryExemption;
  readonly broken: readonly LangWatchQLHistoryBoundClause[];
};

/** The PostgreSQL views are not measured; one class exemption covers every one of them. */
export const LWQL_POSTGRES_HISTORY_EXEMPTION: LangWatchQLHistoryExemption = {
  kind: "debt",
  reason: "PostgreSQL-resident: not measured; the follow-up checks the growing tables' indexes",
  issue: LWQL_HISTORY_DEBT_ISSUE,
  waives: "all",
};

/** Stands in for a twin's bound, so a join's `select` shows whether it reads from it. */
const FLOOR_SENTINEL = "{F}";
/** A `Date`, `Date32`, `DateTime` or `DateTime64` column, wrapped or not. */
const TIME_TYPE = /^(Nullable\(|LowCardinality\()*Date/;

/**
 * The bound of `view` under the rule: a deduplicated view floors or is exempt, a keyed floor owes
 * rows read, a join reads only from the floor, the time column is a date, every exemption and
 * excuse says why. A `debt` is let off only the clauses its `excuses` name.
 */
export function historyBoundOf(view: LangWatchQLViewDefinition): LangWatchQLHistoryBound {
  if (view.postgres !== undefined) {
    return { exemption: LWQL_POSTGRES_HISTORY_EXEMPTION, broken: [] };
  }
  const exemption = view.dedup.historyExemption;
  const strategy = view.dedup.strategy ?? LWQL_DEFAULT_DEDUP_STRATEGY;
  const floored = hasFlooredTwin({ view, strategy });
  const excuses = exemption?.kind === "debt" ? (exemption.excuses ?? []) : [];
  const select = view.join?.select;
  const filled = view.join?.filled;
  // A filled copy is read in the join's place once marked, so it must carry the floor too.
  const filledSql = filled?.select({
    table: filled.table,
    source: view.sourceTable,
    floor: FLOOR_SENTINEL,
  });
  const joinedSql =
    view.join === undefined
      ? undefined
      : select?.({ table: view.join.table, source: view.sourceTable, floor: FLOOR_SENTINEL });
  const timeType = view.columns.find(({ name }) => name === view.timeColumn)?.type ?? "";
  const breaks: Record<LangWatchQLHistoryBoundClause, boolean> = {
    "floor-or-exemption": strategy !== "none" && !floored && exemption === undefined,
    "keyed-floor-debt": floored && view.dedup.floorKind === "keyed" && exemption?.kind !== "debt",
    "join-select":
      view.join !== undefined &&
      (!(joinedSql?.includes(FLOOR_SENTINEL) ?? false) ||
        !(filledSql?.includes(FLOOR_SENTINEL) ?? true)),
    "time-column": !view.timeColumn && exemption === undefined,
    "time-column-type": !!view.timeColumn && !view.dedup.aggregating && !TIME_TYPE.test(timeType),
    "debt-issue": exemption?.kind === "debt" && exemption.issue.trim() === "",
    "exemption-reason": exemption !== undefined && exemption.reason.trim() === "",
    "excuse-reason": excuses.some(({ reason }) => reason.trim() === ""),
  };
  // An excuse with no reason lets off nothing, and none lets off a missing reason.
  const excused = new Set(
    excuses
      .filter(({ clause, reason }) => clause !== "excuse-reason" && reason.trim() !== "")
      .map(({ clause }) => clause),
  );
  return {
    ...(exemption ? { exemption } : {}),
    broken: LWQL_HISTORY_BOUND_CLAUSES.filter((clause) => breaks[clause] && !excused.has(clause)),
  };
}
