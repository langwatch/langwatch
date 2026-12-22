import type { ClickHouseSettings } from "@clickhouse/client";
import {
  type ClickHouseClientResolver,
  ClickHouseColumns,
  type ClickHouseQueryClient,
} from "@langwatch/clickhouse-client";

type EvaluationClickHouseResult = {
  json<T>(): Promise<T[]>;
};

export type EvaluationClickHouseInsert = {
  table: string;
  values: Record<string, unknown>[];
  format: "JSONEachRow";
  clickhouse_settings?: ClickHouseSettings;
};

export type EvaluationClickHouseQuery = {
  query: string;
  query_params: Record<string, unknown>;
  format: "JSONEachRow";
  clickhouse_settings?: ClickHouseSettings;
  /** A declared tenant set: one organization's projects, bound by `TenantId IN (...)`. */
  tenantIds?: readonly string[];
  /** A statement over every tenant; the caller's comment says why (lint-checked). */
  SKIP_TENANT_CHECK?: true;
  /** False when the statement's own time cap is its answer, so the client never runs it again. */
  retryOnTimeout?: false;
  /** Ends the read, retries included, once aborted. */
  signal?: AbortSignal;
  /** Routes the statement to this organization's placement instead of the tenant's. */
  organizationId?: string;
};

export type EvaluationClickHouseClient = {
  insert(input: EvaluationClickHouseInsert): Promise<unknown>;
  query(input: EvaluationClickHouseQuery): Promise<EvaluationClickHouseResult>;
};

export type EvaluationClickHouseResolver = (
  tenantId: string,
) => Promise<EvaluationClickHouseClient>;

/**
 * The late columns the tenant's own target answers, the missing ones as their NULL default. An
 * unreachable client names every column; the read itself then fails as it would have.
 */
export async function lateColumnsOf({
  resolveQueryClient,
  tenantId,
  table,
  alias,
  columns,
}: {
  resolveQueryClient: ClickHouseClientResolver | undefined;
  tenantId: string;
  table: string;
  alias?: string;
  columns: Readonly<Record<string, string>>;
}): Promise<string> {
  const input = alias === undefined ? { table, columns } : { table, alias, columns };
  const client = await resolveQueryClient?.(tenantId).catch(() => undefined);
  if (!client) return ClickHouseColumns.named(input);
  return client.columns({ tenantId }).select(input);
}

/**
 * One tenant's view of the process's routing ClickHouse member. A read runs
 * when its rows are asked for, so each caller names the row type it decodes.
 */
export class ClickHouseEvaluationSession implements EvaluationClickHouseClient {
  constructor(
    private readonly clickhouse: ClickHouseQueryClient,
    private readonly tenantId: string,
  ) {}

  async query(input: EvaluationClickHouseQuery): Promise<EvaluationClickHouseResult> {
    const request = {
      tenantId: this.tenantId,
      ...(input.tenantIds ? { tenantIds: input.tenantIds } : {}),
      ...(input.organizationId === undefined ? {} : { organizationId: input.organizationId }),
      ...(input.SKIP_TENANT_CHECK ? { SKIP_TENANT_CHECK: true as const } : {}),
      ...(input.retryOnTimeout === false ? { retryOnTimeout: false as const } : {}),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
      sql: input.query,
      params: input.query_params,
      ...(input.clickhouse_settings ? { settings: settingsOf(input.clickhouse_settings) } : {}),
    };

    return { json: async <T>() => (await this.clickhouse.query<T>(request)).rows };
  }

  async insert(input: EvaluationClickHouseInsert): Promise<unknown> {
    await this.clickhouse.insert({
      tenantId: this.tenantId,
      table: input.table,
      rows: input.values,
      ...(input.clickhouse_settings ? { settings: settingsOf(input.clickhouse_settings) } : {}),
    });
    return undefined;
  }
}

/** The settings the member takes: booleans as 0/1, everything else unset dropped. */
function settingsOf(settings: Readonly<Record<string, unknown>>): Record<string, string | number> {
  const carried: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(settings)) {
    if (typeof value === "string" || typeof value === "number") carried[name] = value;
    else if (typeof value === "boolean") carried[name] = value ? 1 : 0;
  }
  return carried;
}
