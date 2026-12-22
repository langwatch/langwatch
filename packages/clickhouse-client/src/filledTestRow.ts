import type { ClickHouseClient } from "@clickhouse/client";

/** A sample value of a ClickHouse column type; an unknown type throws by name. */
function sampleOf({ type, name, at }: { type: string; name: string; at: string }): unknown {
  const inner = /^(?:Nullable|LowCardinality)\((.*)\)$/.exec(type)?.[1];
  if (inner !== undefined) return sampleOf({ type: inner, name, at });
  const element = /^Array\((.*)\)$/.exec(type)?.[1];
  if (element !== undefined) return [sampleOf({ type: element, name, at })];
  const map = /^Map\(String, (.*)\)$/.exec(type)?.[1];
  if (map !== undefined) return { [`${name}-key`]: sampleOf({ type: map, name, at }) };
  if (type === "String") return `${name}-value`;
  if (/^DateTime64\(\d\)$/.test(type)) return at;
  // Past 2^53, so a copy that reads it as a JavaScript number changes it.
  if (/^U?Int64$/.test(type)) return "9007199254740993";
  if (/^U?Int(8|16|32)$/.test(type)) return 1;
  if (type === "Float64") return 1.5;
  throw new Error(`filledTestRow has no sample for column ${name} of type ${type}`);
}

/**
 * One row of `table` with every stored column filled (arrays and maps hold one entry), for a test
 * that checks a rewrite carries every column; `overrides` replace the samples.
 */
export async function filledTestRow({
  client,
  table,
  at,
  overrides,
}: {
  client: ClickHouseClient;
  table: string;
  at: string;
  overrides: Record<string, unknown>;
}): Promise<Record<string, unknown>> {
  const result = await client.query({
    query: `
      SELECT name, type
      FROM system.columns
      WHERE database = currentDatabase() AND table = {table:String}
        AND default_kind NOT IN ('MATERIALIZED', 'ALIAS', 'EPHEMERAL')
      ORDER BY position
    `,
    query_params: { table },
    format: "JSONEachRow",
  });
  const columns = (await result.json()) as { name: string; type: string }[];
  if (columns.length === 0) throw new Error(`filledTestRow found no columns of ${table}`);
  const row = Object.fromEntries(
    columns.map(({ name, type }) => [name, sampleOf({ type, name, at })]),
  );
  return { ...row, ...overrides };
}
