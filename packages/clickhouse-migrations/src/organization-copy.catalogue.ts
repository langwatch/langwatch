/**
 * The shared and target catalogues the copy is planned and checked from. Spec:
 * specs/private-dataplane/clickhouse-organization-copy.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";

import type { CopyCatalogueTable } from "./organization-copy.plan.ts";

/** Each table's column names, for the target-side checks. */
export async function columnsByTableOf({
  client,
  database,
}: {
  client: ClickHouseClient;
  database: string;
}): Promise<Map<string, string[]>> {
  const result = await client.query({
    query: "SELECT table, name FROM system.columns WHERE database = {database:String}",
    query_params: { database },
    format: "JSONEachRow",
  });
  const tables = new Map<string, string[]>();
  for (const { table, name } of await result.json<{ table: string; name: string }>()) {
    tables.set(table, [...(tables.get(table) ?? []), name]);
  }
  return tables;
}

/** Every table with its engine, dependent views and columns: what the plan is read from. */
export async function copyCatalogueOf({
  client,
  database,
}: {
  client: ClickHouseClient;
  database: string;
}): Promise<CopyCatalogueTable[]> {
  const tables = await client.query({
    query:
      "SELECT name, engine, create_table_query AS createQuery, dependencies_table AS dependentViews FROM system.tables WHERE database = {database:String}",
    query_params: { database },
    format: "JSONEachRow",
  });
  const columns = await client.query({
    query:
      "SELECT table, name, type, default_kind AS defaultKind FROM system.columns WHERE database = {database:String} ORDER BY table, position",
    query_params: { database },
    format: "JSONEachRow",
  });
  const byTable = new Map<string, { name: string; type: string; defaultKind: string }[]>();
  for (const { table, ...column } of await columns.json<{
    table: string;
    name: string;
    type: string;
    defaultKind: string;
  }>()) {
    byTable.set(table, [...(byTable.get(table) ?? []), column]);
  }
  const rows = await tables.json<Omit<CopyCatalogueTable, "columns">>();
  return rows.map((row) => ({ ...row, columns: byTable.get(row.name) ?? [] }));
}
