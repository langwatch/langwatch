/**
 * The origins the Explorer's reads leave out, as a condition of the filter.
 * Which origins those are is the contract's `explorerHiddenOrigins`.
 */

import { tenantSet } from "@langwatch/clickhouse-markers";
import { DEFAULT_TRACE_ORIGIN, type TraceDateField } from "@langwatch/trace-contract";

/** One compiled condition: a boolean expression and the values it binds. */
export interface TraceFilterWhere {
  sql: string;
  params: Record<string, unknown>;
}

export const HIDDEN_ORIGINS_PARAM = "hiddenOrigins";
export const HIDDEN_ORIGINS_FROM_PARAM = "hiddenOriginsFrom";
export const HIDDEN_ORIGINS_TO_PARAM = "hiddenOriginsTo";

/** Slack around the window: the two tables file a trace under separately folded times. */
export const HIDDEN_ORIGINS_WINDOW_MARGIN_MS = 24 * 60 * 60 * 1000;

/**
 * The exclusion of the hidden origins, or nothing when none are hidden. Looked up by
 * `trace_analytics.Origin` (#10121), decided on each candidate's latest row: an origin can
 * change and older rows stay until a merge (#10163). Updated axis: no lower bound.
 */
export function findHiddenOriginConditions({
  hiddenOrigins,
  timeRange,
  dateField = "occurred",
}: {
  hiddenOrigins: readonly string[];
  timeRange: { from: number; to: number };
  dateField?: TraceDateField;
}): TraceFilterWhere[] {
  if (hiddenOrigins.length === 0) return [];

  const fromBound =
    dateField === "occurred"
      ? { [HIDDEN_ORIGINS_FROM_PARAM]: timeRange.from - HIDDEN_ORIGINS_WINDOW_MARGIN_MS }
      : {};
  const bounds = [
    ...(dateField === "occurred"
      ? [`OccurredAt >= fromUnixTimestamp64Milli({${HIDDEN_ORIGINS_FROM_PARAM}:Int64})`]
      : []),
    `OccurredAt <= fromUnixTimestamp64Milli({${HIDDEN_ORIGINS_TO_PARAM}:Int64})`,
  ];
  const isHidden = `if(Origin = '', '${DEFAULT_TRACE_ORIGIN}', Origin) IN ({${HIDDEN_ORIGINS_PARAM}:Array(String)})`;
  const key = "sipHash128(TenantId, TraceId)";
  const scope = `${tenantSet()} AND ${bounds.join(" AND ")}`;
  const candidates = `SELECT ${key} FROM trace_analytics WHERE ${scope} AND ${isHidden}`;

  return [
    {
      sql:
        `${key} NOT IN (SELECT ${key} FROM trace_analytics WHERE ${scope} AND ${key} IN (${candidates})` +
        ` GROUP BY ${key} HAVING argMax(${isHidden}, UpdatedAt) = 1)`,
      params: {
        [HIDDEN_ORIGINS_PARAM]: [...hiddenOrigins],
        ...fromBound,
        [HIDDEN_ORIGINS_TO_PARAM]: timeRange.to + HIDDEN_ORIGINS_WINDOW_MARGIN_MS,
      },
    },
  ];
}

/** Every condition ANDed into one filter; no condition at all matches every row. */
export function andFilterConditions(conditions: readonly TraceFilterWhere[]): TraceFilterWhere {
  const [only] = conditions;
  if (conditions.length <= 1) return only ?? { sql: "1 = 1", params: {} };

  return {
    sql: conditions.map((condition) => `(${condition.sql})`).join(" AND "),
    params: Object.assign({}, ...conditions.map((condition) => condition.params)),
  };
}

/** The Explorer's hide step: a filter with the hidden origins ANDed in, or nothing at all. */
export function explorerOriginExclusion({
  hiddenOrigins,
  timeRange,
}: {
  hiddenOrigins: readonly string[];
  timeRange: { from: number; to: number };
}): (filter: TraceFilterWhere | undefined) => TraceFilterWhere | undefined {
  const hidden = findHiddenOriginConditions({ hiddenOrigins, timeRange });

  return (filter) => {
    const conditions = [...(filter ? [filter] : []), ...hidden];
    return conditions.length === 0 ? undefined : andFilterConditions(conditions);
  };
}
