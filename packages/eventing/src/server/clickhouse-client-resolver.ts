import type { ClickHouseServingServer } from "@langwatch/clickhouse-client";

export interface EventingClickHouseQueryResult {
  json<Row>(): Promise<Row[]>;
}

export interface EventingClickHouseClient {
  query: (request: {
    query: string;
    query_params?: Record<string, unknown>;
    format: "JSONEachRow";
    /** Set when the read must walk every partition; see the member's cold-scan warning. */
    SKIP_COLD_SCAN_CHECK?: true | undefined;
    /** The tenant set a `TenantId IN {...:Array(String)}` read binds, resolving tenant included. */
    tenantIds?: readonly string[] | undefined;
  }) => Promise<EventingClickHouseQueryResult>;
  insert(request: {
    table: string;
    values: readonly Record<string, unknown>[];
    format: "JSONEachRow";
    clickhouse_settings: Record<string, number>;
    /** The tenant set a batch of several tenants' rows declares, resolving tenant included. */
    tenantIds?: readonly string[] | undefined;
  }): Promise<unknown>;
}

/**
 * Tenant-aware ClickHouse resolution is composed by the process root. Eventing
 * uses this port and never reads routing configuration or constructs clients.
 */
export type EventingClickHouseClientResolver = (
  tenantId: string,
) => Promise<EventingClickHouseClient>;

/**
 * One statement replay runs, in the routed ClickHouse member's own vocabulary (ARCHITECTURE §7): it
 * names its tenant, and a statement spanning every tenant names none (`""`) with a written reason.
 */
export interface EventingClickHouseReplayStatement {
  tenantId: string;
  /** Sends a statement that names no tenant to the server this organization or placement is on. */
  organizationId?: string;
  sql: string;
  params?: Record<string, unknown> | undefined;
  /** ClickHouse settings for this statement alone. */
  settings?: Record<string, string | number> | undefined;
  /** Set when the statement genuinely spans tenants; see the member's tenant-scope guard. */
  SKIP_TENANT_CHECK?: true | undefined;
  /** Set when the read must walk every partition; see the member's cold-scan warning. */
  SKIP_COLD_SCAN_CHECK?: true | undefined;
}

/**
 * The reads replay needs, which the routed member answers itself, so no adapter stands between
 * them: whole results, streamed rows (a batch's memory stays bounded by the accumulators rather
 * than its event count), and `command` for the post-replay `OPTIMIZE TABLE`.
 */
export interface EventingClickHouseReplayClient {
  query<Row>(request: EventingClickHouseReplayStatement): Promise<{ rows: Row[] }>;
  stream<Row>(request: EventingClickHouseReplayStatement): AsyncIterable<Row[]>;
  command(request: EventingClickHouseReplayStatement): Promise<void>;
  /** Each routed organization or placement and its server's URL; absent, there is none. */
  privateRoutes?(): ReadonlyMap<string, string>;
  /** The server that serves each tenant now; needed once a private route exists. */
  servingServersOfTenants?(input: {
    tenantIds: Iterable<string>;
  }): Promise<ReadonlyMap<string, ClickHouseServingServer>>;
  /** The same before and after a read that no move of organizations fell into. */
  moveMark?(): string | null;
}
