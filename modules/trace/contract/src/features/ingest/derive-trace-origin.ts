import { queryNamesField } from "../query/trace-query-analysis.ts";

/**
 * Origin is stamped late, so unresolved traces lack the key. ClickHouse returns
 * empty string for missing keys; SQL and in-memory readers must coalesce identically.
 */
export const DEFAULT_TRACE_ORIGIN = "application";

/** ClickHouse expression producing the same value `deriveTraceOrigin` does. */
export const TRACE_ORIGIN_CLICKHOUSE_EXPRESSION = `if(Attributes['langwatch.origin'] = '', '${DEFAULT_TRACE_ORIGIN}', Attributes['langwatch.origin'])`;

/**
 * trace_summaries' own origin column (goose 00137): the projection writes `deriveTraceOrigin`,
 * and its DEFAULT is the expression above, so a part written before it computes the same value.
 */
export const TRACE_ORIGIN_COLUMN = "Origin";

/** How trace_summaries SQL reads origin: the column once the target has it, else the map. */
export function traceOriginSql({ hasOriginColumn }: { hasOriginColumn: boolean }): string {
  return hasOriginColumn ? TRACE_ORIGIN_COLUMN : TRACE_ORIGIN_CLICKHOUSE_EXPRESSION;
}

/** Read a trace's origin from its attributes, applying the same default. */
export function deriveTraceOrigin(attributes: Record<string, unknown> | undefined): string {
  const origin = attributes?.["langwatch.origin"];

  return typeof origin === "string" && origin !== "" ? origin : DEFAULT_TRACE_ORIGIN;
}

/** Langy's own turns trace into the customer's project (ADR-061) under this origin. */
export const LANGY_TRACE_ORIGIN = "langy";

/**
 * The origins the Explorer leaves out unless the query names `origin`: Langy's
 * turns are not the customer's traffic, but the origin facet keeps the pick. A
 * personal project hides nothing: there they are the owner's own traffic.
 */
export function explorerHiddenOrigins(
  query: string | null | undefined,
  { personalProject = false }: { personalProject?: boolean } = {},
): string[] {
  if (personalProject) return [];

  return queryNamesField(query ?? "", "origin") ? [] : [LANGY_TRACE_ORIGIN];
}
