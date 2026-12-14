/**
 * Whether a bounded read of a view stops at the window, or why its catalog entry says it may not:
 * the rule every catalog view passes, so none ships reading its whole history unremarked.
 * @see specs/lwql/dedup-floor.feature
 * @see modules/analytics/adrs/006-stock-widget-views-latest-in-order.md
 */

import type { LangWatchQLViewDefinition } from "../services/langwatch-ql-catalog-shapes.service.ts";
import { hasFlooredTwin } from "./lwql-dedup-floor.rules.ts";
import {
  type LangWatchQLHistoryExemption,
  LWQL_DEFAULT_DEDUP_STRATEGY,
  LWQL_HISTORY_DEBT_ISSUE,
} from "./lwql-view-dedup-shape.rules.ts";

/** Each clause of the rule, by the name a broken one is reported under. */
const LWQL_HISTORY_BOUND_CLAUSES = [
  "floor-or-exemption",
  "keyed-floor-debt",
  "join-select",
  "time-column",
  "time-column-type",
  "debt-issue",
  "exemption-reason",
] as const;
export type LangWatchQLHistoryBoundClause = (typeof LWQL_HISTORY_BOUND_CLAUSES)[number];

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
 * rows read, a join reads only from the floor, the time column is a date, every exemption says why.
 */
export function historyBoundOf(view: LangWatchQLViewDefinition): LangWatchQLHistoryBound {
  if (view.postgres !== undefined) {
    return { exemption: LWQL_POSTGRES_HISTORY_EXEMPTION, broken: [] };
  }
  const exemption = view.dedup.historyExemption;
  const strategy = view.dedup.strategy ?? LWQL_DEFAULT_DEDUP_STRATEGY;
  const floored = hasFlooredTwin({ view, strategy });
  // Owning the whole history defers the floor's own clauses to the fix that floors the view.
  const waivesAll = exemption?.kind === "debt" && exemption.waives === "all";
  const select = view.join?.select;
  const timeType = view.columns.find(({ name }) => name === view.timeColumn)?.type ?? "";
  const breaks: Record<LangWatchQLHistoryBoundClause, boolean> = {
    "floor-or-exemption": strategy !== "none" && !floored && exemption === undefined,
    "keyed-floor-debt": floored && view.dedup.floorKind === "keyed" && exemption?.kind !== "debt",
    "join-select":
      !waivesAll &&
      view.join !== undefined &&
      !(select?.(view.join.table, FLOOR_SENTINEL).includes(FLOOR_SENTINEL) ?? false),
    "time-column": !view.timeColumn && exemption === undefined,
    "time-column-type":
      !waivesAll && !!view.timeColumn && !view.dedup.aggregating && !TIME_TYPE.test(timeType),
    "debt-issue": exemption?.kind === "debt" && exemption.issue.trim() === "",
    "exemption-reason": exemption !== undefined && exemption.reason.trim() === "",
  };
  return {
    ...(exemption ? { exemption } : {}),
    broken: LWQL_HISTORY_BOUND_CLAUSES.filter((clause) => breaks[clause]),
  };
}
