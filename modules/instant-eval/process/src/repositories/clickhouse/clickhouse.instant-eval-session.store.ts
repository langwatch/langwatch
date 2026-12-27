/**
 * What the process hands this module (ADR-147). The ClickHouse surface is
 * declared structurally so the package does not depend on the driver.
 */
type InstantEvalClickHouseClient = {
  query<T>(input: {
    query: string;
    query_params?: Record<string, unknown>;
    format: "JSONEachRow";
    clickhouse_settings?: Record<string, string | number | boolean | undefined>;
    /** One organisation's projects a `TenantId IN (...)` read binds, exactly. */
    tenantIds?: readonly string[];
    /** False when the statement's own time limit is its answer. */
    retryOnTimeout?: false;
  }): Promise<{ json(): Promise<T[]> }>;
  insert(input: {
    table: string;
    values: Record<string, unknown>[];
    format?: "JSONEachRow";
    clickhouse_settings?: Record<string, string | number | boolean | undefined>;
  }): Promise<unknown>;
};

/** Resolves the tenant's ClickHouse client; every read names the tenant first. */
export type InstantEvalClickHouseResolver = (
  tenantId: string,
) => Promise<InstantEvalClickHouseClient>;

/**
 * The process's one routing ClickHouse member, carried per tenant. Not a
 * second connection — the member already routes and guards every statement.
 */
export type InstantEvalClickHouseMember = {
  query<T>(input: {
    tenantId: string;
    sql: string;
    params?: Record<string, unknown>;
    settings?: Record<string, string | number>;
    tenantIds?: readonly string[];
    retryOnTimeout?: false;
    /** A tenantless row read on the tenant's own server, such as a fill's mark. */
    SKIP_TENANT_CHECK?: true;
  }): Promise<{ rows: T[] }>;
  insert(input: {
    tenantId: string;
    table: string;
    rows: Record<string, unknown>[];
    settings?: Record<string, string | number>;
  }): Promise<unknown>;
  /** The erasure's deletes: each is sent once and waited for, however long it runs. */
  mutate(input: {
    mutations: readonly {
      tenantId: string;
      table: string;
      change: string;
      where: string;
      params: Record<string, string | readonly string[]>;
    }[];
  }): Promise<void>;
  /** A statement that returns no rows, such as a fill's `ALTER TABLE`. */
  command(input: {
    tenantId: string;
    table: string;
    kind: "write";
    sql: string;
    params?: Record<string, unknown>;
    settings?: Record<string, string | number>;
  }): Promise<unknown>;
};

/** One tenant's view of the process member, as a repository reads it. */
export class ClickHouseInstantEvalSession implements InstantEvalClickHouseClient {
  constructor(
    private readonly clickhouse: InstantEvalClickHouseMember,
    private readonly tenantId: string,
  ) {}

  async query<T>(input: {
    query: string;
    query_params?: Record<string, unknown>;
    format: "JSONEachRow";
    clickhouse_settings?: Record<string, string | number | boolean | undefined>;
    tenantIds?: readonly string[];
    retryOnTimeout?: false;
  }): Promise<{ json(): Promise<T[]> }> {
    const { rows } = await this.clickhouse.query<T>({
      tenantId: this.tenantId,
      sql: input.query,
      ...(input.query_params ? { params: input.query_params } : {}),
      ...(input.clickhouse_settings ? { settings: settingsOf(input.clickhouse_settings) } : {}),
      ...(input.tenantIds ? { tenantIds: input.tenantIds } : {}),
      ...(input.retryOnTimeout === false ? { retryOnTimeout: false as const } : {}),
    });
    return { json: () => Promise.resolve(rows) };
  }

  async insert(input: {
    table: string;
    values: Record<string, unknown>[];
    clickhouse_settings?: Record<string, string | number | boolean | undefined>;
  }): Promise<unknown> {
    await this.clickhouse.insert({
      tenantId: this.tenantId,
      table: input.table,
      rows: input.values,
      ...(input.clickhouse_settings ? { settings: settingsOf(input.clickhouse_settings) } : {}),
    });
    return undefined;
  }
}

/** The settings the member takes: booleans and absences dropped. */
function settingsOf(
  settings: Record<string, string | number | boolean | undefined>,
): Record<string, string | number> {
  const carried: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(settings)) {
    if (typeof value === "string" || typeof value === "number") carried[name] = value;
    else if (typeof value === "boolean") carried[name] = value ? 1 : 0;
  }
  return carried;
}
