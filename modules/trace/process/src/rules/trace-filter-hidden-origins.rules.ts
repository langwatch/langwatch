/**
 * The origins the Explorer's reads leave out, as a condition of the filter.
 * Which origins those are is the contract's `explorerHiddenOrigins`.
 */

import { TRACE_ORIGIN_COLUMN } from "@langwatch/trace-contract";

/** One compiled condition: a boolean expression and the values it binds. */
export interface TraceFilterWhere {
  sql: string;
  params: Record<string, unknown>;
}

export const HIDDEN_ORIGINS_PARAM = "hiddenOrigins";

/**
 * The exclusion of the hidden origins, or nothing when none are hidden. `origin` is how the
 * statement reads a row's origin (`traceOriginSql`): the Origin column, which never loads the
 * Attributes map; either way an unstamped trace counts as "application" and is kept.
 */
export function findHiddenOriginConditions({
  hiddenOrigins,
  origin = TRACE_ORIGIN_COLUMN,
}: {
  hiddenOrigins: readonly string[];
  origin?: string;
}): TraceFilterWhere[] {
  if (hiddenOrigins.length === 0) return [];

  return [
    {
      sql: `${origin} NOT IN ({${HIDDEN_ORIGINS_PARAM}:Array(String)})`,
      params: { [HIDDEN_ORIGINS_PARAM]: [...hiddenOrigins] },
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
  origin,
}: {
  hiddenOrigins: readonly string[];
  origin?: string;
}): (filter: TraceFilterWhere | undefined) => TraceFilterWhere | undefined {
  const hidden = findHiddenOriginConditions({ hiddenOrigins, ...(origin ? { origin } : {}) });

  return (filter) => {
    const conditions = [...(filter ? [filter] : []), ...hidden];
    return conditions.length === 0 ? undefined : andFilterConditions(conditions);
  };
}
