/**
 * Copies one organization's rows from the shared ClickHouse to its own server, which pulls them
 * through remote() or remoteSecure(); the source password never reaches a log or an error.
 * Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 */
import type { ClickHouseClient } from "@clickhouse/client";

import {
  countsWithFinal,
  planOrganizationCopy,
  type CopyCatalogueTable,
  type TableCopyPlan,
} from "./organization-copy.plan.ts";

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

function quoted({ identifier }: { identifier: string }): string {
  if (!IDENTIFIER.test(identifier)) throw new Error(`Refusing the identifier ${identifier}`);
  return `\`${identifier}\``;
}

function literal({ value }: { value: string }): string {
  return `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
}

function verdictOf({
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

/** Long copies keep the HTTP connection alive with progress headers and never time out. */
const COPY_SETTINGS = {
  send_progress_in_http_headers: 1,
  http_headers_progress_interval_ms: "60000",
  max_execution_time: 0,
} as const;

/** The catalogue, the counts and the copy for one organization between two servers. */
export class ClickHouseOrganizationCopy {
  private constructor(
    private readonly options: {
      source: ClickHouseClient;
      target: ClickHouseClient;
      sourceDatabase: string;
      targetDatabase: string;
      access: CopySourceAccess;
      tenantIds: readonly string[];
      window: CopyWindow;
      excluded: readonly string[];
    },
  ) {}

  static create(options: {
    source: ClickHouseClient;
    target: ClickHouseClient;
    sourceDatabase: string;
    targetDatabase: string;
    access: CopySourceAccess;
    /** The organization's id and every one of its project ids. */
    tenantIds: readonly string[];
    window: CopyWindow;
    /** Tables left out by name. */
    excluded?: readonly string[];
  }): ClickHouseOrganizationCopy {
    if (options.tenantIds.length === 0) throw new Error("No tenant ids to copy");
    return new ClickHouseOrganizationCopy({ ...options, excluded: options.excluded ?? [] });
  }

  /** The plan with each table's counts; writes nothing. A real copy migrates the target first. */
  plan(): Promise<OrganizationCopyReport> {
    return this.planWith({ migrated: false });
  }

  private async planWith({ migrated }: { migrated: boolean }): Promise<OrganizationCopyReport> {
    const plans = await this.planTables();
    const targetTables = await this.tablesOf({
      client: this.options.target,
      database: this.options.targetDatabase,
    });
    const tables: TableCopyReport[] = [];
    for (const plan of plans) tables.push(await this.planReport({ plan, targetTables, migrated }));
    const refusals = tables.flatMap((table) =>
      table.verdict === "refused" ? [`${table.plan.table}: ${table.note ?? "refused"}`] : [],
    );
    return { dryRun: true, tables, refusals, shortfalls: [] };
  }

  /**
   * Plans over the migrated target, refuses before writing anything if any table is refused, then
   * copies and verifies.
   */
  async copy(): Promise<OrganizationCopyReport> {
    const planned = await this.planWith({ migrated: true });
    if (planned.refusals.length > 0) throw new OrganizationCopyRefusedError(planned);
    const tables: TableCopyReport[] = [];
    for (const report of planned.tables) {
      if (report.plan.action === "copy") await this.copyTable({ plan: report.plan });
    }
    for (const report of planned.tables) tables.push(await this.verify({ report }));
    const shortfalls = tables.flatMap((table) =>
      table.plan.action === "copy" && table.verdict === "target has fewer"
        ? [table.plan.table]
        : [],
    );
    const report = { dryRun: false, tables, refusals: [], shortfalls };
    // With no --until, rows the shared server took after the copy began count as a shortfall too.
    const closed = this.options.window.until !== undefined;
    if (closed && shortfalls.length > 0) throw new OrganizationCopyShortfallError(report);
    return report;
  }

  private windowed(): boolean {
    return this.options.window.since !== undefined || this.options.window.until !== undefined;
  }

  private async planTables(): Promise<TableCopyPlan[]> {
    const tables = await this.catalogueOf({
      client: this.options.source,
      database: this.options.sourceDatabase,
    });
    return planOrganizationCopy({
      tables,
      windowed: this.windowed(),
      excluded: this.options.excluded,
    });
  }

  private async planReport({
    plan,
    targetTables,
    migrated,
  }: {
    plan: TableCopyPlan;
    targetTables: ReadonlyMap<string, readonly string[]>;
    migrated: boolean;
  }): Promise<TableCopyReport> {
    const empty = { sourceRows: null, targetRowsBefore: null, targetRowsAfter: null };
    if (plan.action === "skip") return { plan, ...empty, verdict: "skipped", note: plan.reason };
    if (plan.action === "blocked") return { plan, ...empty, verdict: "refused", note: plan.reason };
    const targetColumns = targetTables.get(plan.table);
    if (targetColumns === undefined) {
      const sourceRows = await this.count({ plan, side: "source" });
      return migrated
        ? {
            plan,
            ...empty,
            sourceRows,
            verdict: "refused",
            note: "missing on the target after migrating it",
          }
        : {
            plan,
            ...empty,
            sourceRows,
            verdict: "planned",
            note: "missing on the target: the copy migrates it first",
          };
    }
    const sourceRows = await this.count({ plan, side: "source" });
    const targetRowsBefore = await this.count({ plan, side: "target", final: false });
    const note = this.refusalOf({ plan, targetColumns, targetRowsBefore });
    return {
      plan,
      sourceRows,
      targetRowsBefore,
      targetRowsAfter: null,
      verdict: note === null ? "planned" : "refused",
      note,
    };
  }

  /** Rows already on the target would be counted twice unless the table collapses repeats. */
  private refusalOf({
    plan,
    targetColumns,
    targetRowsBefore,
  }: {
    plan: Extract<TableCopyPlan, { action: "copy" | "refill" }>;
    targetColumns: readonly string[];
    targetRowsBefore: number;
  }): string | null {
    if (plan.action === "copy") {
      const missing = plan.columns.filter((column) => !targetColumns.includes(column));
      if (missing.length > 0)
        return `the target lacks columns ${missing.join(", ")}: migrate it first`;
      if (plan.repeatable || targetRowsBefore === 0) return null;
      return `the target already holds ${targetRowsBefore} of these rows and the table does not collapse repeats`;
    }
    if (targetRowsBefore === 0 || this.windowed()) return null;
    return `the target already holds ${targetRowsBefore} rows the view would add to again`;
  }

  private async copyTable({
    plan,
  }: {
    plan: Extract<TableCopyPlan, { action: "copy" }>;
  }): Promise<void> {
    const columns = plan.columns.map((identifier) => quoted({ identifier })).join(", ");
    const { address, secure, user, password } = this.options.access;
    const remote = `${secure ? "remoteSecure" : "remote"}(${[
      address,
      this.options.sourceDatabase,
      plan.table,
      user,
      password,
    ]
      .map((value) => literal({ value }))
      .join(", ")})`;
    const into = `${quoted({ identifier: this.options.targetDatabase })}.${quoted({ identifier: plan.table })}`;
    const { where, params } = this.filterOf({ plan, timeColumn: plan.timeColumn });
    try {
      await this.options.target.command({
        query: `INSERT INTO ${into} (${columns}) SELECT ${columns} FROM ${remote} WHERE ${where}`,
        query_params: params,
        clickhouse_settings: COPY_SETTINGS,
      });
    } catch (error) {
      throw this.redacted({ error, table: plan.table });
    }
  }

  private redacted({ error, table }: { error: unknown; table: string }): Error {
    return redactedCopyFailure({ error, table, password: this.options.access.password });
  }

  private async verify({ report }: { report: TableCopyReport }): Promise<TableCopyReport> {
    const { plan } = report;
    if (plan.action !== "copy" && plan.action !== "refill") return report;
    if (plan.action === "refill" && this.windowed()) {
      return {
        ...report,
        verdict: "not compared",
        note: "a view's rows carry no write time to window by",
      };
    }
    const sourceRows = await this.count({ plan, side: "source" });
    const targetRowsAfter = await this.count({ plan, side: "target" });
    const verdict = verdictOf({ sourceRows, targetRowsAfter });
    const note =
      plan.action === "refill" && verdict === "target has fewer"
        ? "refilled by a view: its rows on shared can outlive their source rows"
        : null;
    return { ...report, sourceRows, targetRowsAfter, verdict, note };
  }

  private filterOf({
    plan,
    timeColumn,
  }: {
    plan: Extract<TableCopyPlan, { action: "copy" | "refill" }>;
    timeColumn: string | null;
  }): { where: string; params: Record<string, unknown> } {
    const clauses = [`${quoted({ identifier: plan.tenantColumn })} IN {tenants:Array(String)}`];
    const params: Record<string, unknown> = { tenants: [...this.options.tenantIds] };
    const { since, until } = this.options.window;
    if (timeColumn !== null && since !== undefined) {
      clauses.push(
        `${quoted({ identifier: timeColumn })} >= parseDateTime64BestEffort({since:String}, 3, 'UTC')`,
      );
      params.since = since;
    }
    if (timeColumn !== null && until !== undefined) {
      clauses.push(
        `${quoted({ identifier: timeColumn })} < parseDateTime64BestEffort({until:String}, 3, 'UTC')`,
      );
      params.until = until;
    }
    return { where: clauses.join(" AND "), params };
  }

  /** Rows in the filter; with FINAL where the engine collapses rows, so both sides compare. */
  private async count({
    plan,
    side,
    final = true,
  }: {
    plan: Extract<TableCopyPlan, { action: "copy" | "refill" }>;
    side: "source" | "target";
    final?: boolean;
  }): Promise<number> {
    const client = side === "source" ? this.options.source : this.options.target;
    const database = side === "source" ? this.options.sourceDatabase : this.options.targetDatabase;
    const timeColumn = plan.action === "copy" ? plan.timeColumn : null;
    const { where, params } = this.filterOf({ plan, timeColumn });
    const withFinal = final && countsWithFinal({ engine: plan.engine }) ? " FINAL" : "";
    const from = `${quoted({ identifier: database })}.${quoted({ identifier: plan.table })}${withFinal}`;
    const result = await client.query({
      query: `SELECT count() AS rows FROM ${from} WHERE ${where}`,
      query_params: params,
      format: "JSONEachRow",
    });
    const [row] = await result.json<{ rows: string | number }>();
    return Number(row?.rows ?? 0);
  }

  /** Table name to its insertable column names. */
  private async tablesOf({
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

  private async catalogueOf({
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
}
