import type { ClickHouseQueryClient, IdBoundOptions } from "@langwatch/clickhouse-client";

/**
 * The ClickHouse surface this feature uses, structurally, so the package
 * does not depend on the driver — the driver's stricter types (a nested-map
 * setting, a typed insert result) are not assignable here (contravariance).
 */
export type GatewayClickHouseClient = {
  query(input: {
    query: string;
    query_params?: Record<string, unknown>;
    format: "JSONEachRow";
    clickhouse_settings?: Record<string, string | number | boolean | undefined>;
    /** Set when the statement genuinely spans tenants; see the tenant-scope guard. */
    SKIP_TENANT_CHECK?: true;
    /** Set when the read must walk every partition; see the cold-scan detector. */
    SKIP_COLD_SCAN_CHECK?: true;
    /** One organisation's projects a `TenantId IN (...)` read binds, exactly. */
    tenantIds?: readonly string[];
    /** False when the statement's own time limit is its answer. */
    retryOnTimeout?: false;
    /** Abandons the read, retries included, once it aborts. */
    signal?: AbortSignal;
    /** For a statement carrying `{{idBound}}`: a time the caller has, and today's fallback. */
    idBound?: IdBoundOptions;
  }): Promise<{ json<T = unknown>(): Promise<T[]> }>;
  insert(input: {
    table: string;
    values: Record<string, unknown>[];
    format?: "JSONEachRow";
    clickhouse_settings?: Record<string, string | number | boolean | undefined>;
  }): Promise<unknown>;
};

export type GatewayClickHouseResolver = (tenantId: string) => Promise<GatewayClickHouseClient>;

/** Resolves the tenant-scoped ClickHouse client at the Gateway boundary. */
export interface GatewayClickHouse {
  resolve(tenantId: string): Promise<GatewayClickHouseClient>;
}

/**
 * One tenant's view of the process's ONE routing ClickHouse client: the
 * driver-shaped calls the gateway repositories make, translated to the
 * routing client's own. A private server answers when `organizationId` names one.
 */
export class ClickHouseGatewaySession implements GatewayClickHouseClient {
  static create(input: {
    clickhouse: ClickHouseQueryClient;
    tenantId: string;
    organizationId?: string | undefined;
    serverUrl?: string | undefined;
  }): ClickHouseGatewaySession {
    return new ClickHouseGatewaySession(input);
  }

  private readonly clickhouse: ClickHouseQueryClient;
  private readonly tenantId: string;
  /** Routes an install-wide read to one private server; the shared one when absent. */
  private readonly organizationId: string | undefined;
  /** The server that read is for: its answer is refused once the organization moved off it. */
  private readonly serverUrl: string | undefined;

  private constructor(input: {
    clickhouse: ClickHouseQueryClient;
    tenantId: string;
    organizationId?: string | undefined;
    serverUrl?: string | undefined;
  }) {
    this.clickhouse = input.clickhouse;
    this.tenantId = input.tenantId;
    this.organizationId = input.organizationId;
    this.serverUrl = input.serverUrl;
  }

  async query(input: {
    query: string;
    query_params?: Record<string, unknown>;
    format: "JSONEachRow";
    clickhouse_settings?: Record<string, string | number | boolean | undefined>;
    SKIP_TENANT_CHECK?: true;
    SKIP_COLD_SCAN_CHECK?: true;
    tenantIds?: readonly string[];
    retryOnTimeout?: false;
    signal?: AbortSignal;
    idBound?: IdBoundOptions;
  }): Promise<{ json<T = unknown>(): Promise<T[]> }> {
    const { rows } = await this.clickhouse.query<unknown>({
      tenantId: this.tenantId,
      ...(this.organizationId === undefined ? {} : { organizationId: this.organizationId }),
      sql: input.query,
      params: input.query_params,
      settings: input.clickhouse_settings as Record<string, string | number> | undefined,
      SKIP_TENANT_CHECK: input.SKIP_TENANT_CHECK,
      ...(input.SKIP_COLD_SCAN_CHECK === true ? { SKIP_COLD_SCAN_CHECK: true as const } : {}),
      ...(input.tenantIds ? { tenantIds: input.tenantIds } : {}),
      ...(input.retryOnTimeout === false ? { retryOnTimeout: false as const } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.idBound === undefined ? {} : { idBound: input.idBound }),
    });

    this.assertStillRouted();
    return { json: <T = unknown>() => Promise.resolve(rows as T[]) };
  }

  /** The client routes by organization when it sends, so a move can take a read elsewhere. */
  private assertStillRouted(): void {
    if (this.serverUrl === undefined || this.organizationId === undefined) return;
    if (this.clickhouse.privateRoutes().get(this.organizationId) === this.serverUrl) return;
    throw new Error("The organization moved to another ClickHouse server during the read.");
  }

  async insert(input: {
    table: string;
    values: Record<string, unknown>[];
    format?: "JSONEachRow";
    clickhouse_settings?: Record<string, string | number | boolean | undefined>;
  }): Promise<unknown> {
    await this.clickhouse.insert({
      tenantId: this.tenantId,
      table: input.table,
      rows: input.values,
      settings: input.clickhouse_settings as Record<string, string | number> | undefined,
    });

    return undefined;
  }
}
