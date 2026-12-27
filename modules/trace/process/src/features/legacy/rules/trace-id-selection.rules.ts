/**
 * ClickHouse refuses a query parameter over 128 KB ("Field value too long"), which is about 3,700
 * trace ids of 32 characters. This many ids stay under it at up to 128 characters each.
 */
const IDS_PER_PARAMETER = 1_000;

/** A condition on a trace id column, with the parameters it reads. */
export type TraceIdSelection = Readonly<{ sql: string; params: Record<string, string[]> }>;

/**
 * Whether `column` is one of these ids. More ids than one parameter takes are bound as
 * `traceIds0`, `traceIds1` and so on, with no plain `traceIds` that holds only some of them.
 */
export function traceIdSelection({
  column,
  traceIds,
}: {
  column: string;
  traceIds: string[];
}): TraceIdSelection {
  const isIn = (name: string) => `${column} IN ({${name}:Array(String)})`;
  if (traceIds.length <= IDS_PER_PARAMETER) return { sql: isIn("traceIds"), params: { traceIds } };

  const params: Record<string, string[]> = {};
  for (let from = 0; from < traceIds.length; from += IDS_PER_PARAMETER) {
    params[`traceIds${from / IDS_PER_PARAMETER}`] = traceIds.slice(from, from + IDS_PER_PARAMETER);
  }
  return { sql: `(${Object.keys(params).map(isIn).join(" OR ")})`, params };
}
