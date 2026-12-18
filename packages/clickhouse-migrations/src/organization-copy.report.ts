/**
 * The organization copy's report, its errors, the catalogue reads and the checks it runs before it
 * writes, with the SQL quoting the copy statements share. Spec:
 * specs/private-dataplane/clickhouse-organization-copy.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";

import type { CopyCatalogueTable, TableCopyPlan } from "./organization-copy.plan.ts";

/** How the target server reaches the shared one over the native protocol. */
export interface CopySourceAccess {
  /** `host:port` of the shared server's native port, as the target server resolves it. */
  readonly address: string;
  /** `remoteSecure()` over TLS, or `remote()` in the clear. */
  readonly secure: boolean;
  readonly user: string;
  readonly password: string;
}

/** Rows written in `[since, until)`, by each table's write-time column. */
export interface CopyWindow {
  readonly since?: string | undefined;
  readonly until?: string | undefined;
}

export type TableCopyVerdict =
  | "planned"
  | "skipped"
  | "refused"
  | "match"
  | "target has more"
  | "target has fewer"
  | "not compared";

export interface TableCopyReport {
  readonly plan: TableCopyPlan;
  readonly sourceRows: number | null;
  readonly targetRowsBefore: number | null;
  readonly targetRowsAfter: number | null;
  readonly verdict: TableCopyVerdict;
  readonly note: string | null;
}

export interface OrganizationCopyReport {
  readonly dryRun: boolean;
  readonly tables: readonly TableCopyReport[];
  /** Why nothing was written; empty when the copy ran or would run. */
  readonly refusals: readonly string[];
  /**
   * Copied tables whose target holds fewer rows than the source after the copy. Without --until
   * that includes rows written since the copy began, which a delta copy with --since takes.
   */
  readonly shortfalls: readonly string[];
}

export class OrganizationCopyRefusedError extends Error {
  constructor(readonly report: OrganizationCopyReport) {
    super(`The organization copy was refused: ${report.refusals.join("; ")}`);
    this.name = "OrganizationCopyRefusedError";
  }
}

export class OrganizationCopyShortfallError extends Error {
  constructor(readonly report: OrganizationCopyReport) {
    super(`The target holds fewer rows than the source in: ${report.shortfalls.join(", ")}`);
    this.name = "OrganizationCopyShortfallError";
  }
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.]*$/;

export function quoted({ identifier }: { identifier: string }): string {
  if (!IDENTIFIER.test(identifier)) throw new Error(`Refusing the identifier ${identifier}`);
  return `\`${identifier}\``;
}

export function literal({ value }: { value: string }): string {
  return `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
}

export function verdictOf({
  sourceRows,
  targetRowsAfter,
}: {
  sourceRows: number;
  targetRowsAfter: number;
}): TableCopyVerdict {
  if (targetRowsAfter === sourceRows) return "match";
  return targetRowsAfter > sourceRows ? "target has more" : "target has fewer";
}

/** A failed copy statement as an error naming the table, with the source password cut out. */
export function redactedCopyFailure({
  error,
  table,
  password,
}: {
  error: unknown;
  table: string;
  password: string;
}): Error {
  const message = error instanceof Error ? error.message : String(error);
  const secrets = [password, literal({ value: password }).slice(1, -1)].filter(
    (value) => value !== "",
  );
  const safe = secrets.reduce((text, secret) => text.replaceAll(secret, "<redacted>"), message);
  return new Error(`Copying ${table} failed: ${safe}`);
}

/**
 * Refuses when the source and the target are one database on one server, which a host known by
 * two names hides from the URL check. Runs before the target is migrated or written.
 */
export async function assertDistinctCopyServers({
  source,
  target,
  sourceDatabase,
  targetDatabase,
}: {
  source: Pick<ClickHouseClient, "query">;
  target: Pick<ClickHouseClient, "query">;
  sourceDatabase: string;
  targetDatabase: string;
}): Promise<void> {
  const idOf = async (client: Pick<ClickHouseClient, "query">) => {
    const result = await client.query({
      query: "SELECT toString(serverUUID()) AS id",
      format: "JSONEachRow",
    });
    const [row] = await result.json<{ id: string }>();
    return row?.id ?? "";
  };
  const [sourceId, targetId] = await Promise.all([idOf(source), idOf(target)]);
  if (sourceId !== "" && sourceId === targetId && sourceDatabase === targetDatabase) {
    throw new Error("The copy target is the shared database itself: refusing to touch it");
  }
}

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
