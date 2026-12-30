import {
  AuthorizedClickHouse,
  type ClickHouseColumns,
  type ClickHouseQueryClient,
  type IdBoundOptions,
} from "@langwatch/clickhouse-client";

/** Minimal ClickHouse client primitive; rows arrive unknown and each caller parses its own. */
export interface TraceClickHouseClient {
  query(input: {
    query: string;
    query_params?: Record<string, unknown>;
    format: "JSONEachRow";
    clickhouse_settings?: Record<string, string | number>;
    /** False when the statement's own time limit is its answer. */
    retryOnTimeout?: false;
    /** For a statement carrying `{{idBound}}`: a time the caller has, and today's fallback. */
    idBound?: IdBoundOptions;
  }): Promise<{ json(): Promise<unknown[]> }>;
  /** A select list naming only the columns this tenant's target has, the rest as defaults. */
  select?(input: Parameters<ClickHouseColumns["select"]>[0]): Promise<string>;
}

export interface TraceClickHouseWriteClient extends TraceClickHouseClient {
  insert(input: {
    table: string;
    /**
     * Read-only on purpose: nothing behind this port mutates the batch it
     * is handed, so a caller holding a `readonly` row array (the Eventing
     * client a background process composes) satisfies it without copying.
     */
    values: readonly unknown[];
    /** The columns the rows carry; needed to write a MATERIALIZED one. Mutable, as the vendor's. */
    columns?: [string, ...string[]];
    format: "JSONEachRow";
    clickhouse_settings?: Record<string, string | number>;
  }): Promise<unknown>;
}

export type TraceClickHouseResolver = (tenantId: string) => Promise<TraceClickHouseClient>;
export type TraceClickHouseWriteResolver = (
  tenantId: string,
) => Promise<TraceClickHouseWriteClient>;

export abstract class TraceClickHouse {
  abstract resolve(tenantId: string): Promise<TraceClickHouseClient>;
}

/**
 * The routed ClickHouse member, adapted to the low-level client Trace's
 * repositories ask for. One tenant per resolution, exactly as the tables' own
 * rule requires: every statement names its tenant.
 */
export class MemberTraceClickHouseClientRepository implements TraceClickHouseWriteClient {
  /** The member, as the tenant-keyed resolver every Trace repository takes. */
  static resolverFor(clickhouse: ClickHouseQueryClient): TraceClickHouseWriteResolver {
    return (tenantId) =>
      Promise.resolve(MemberTraceClickHouseClientRepository.create({ clickhouse, tenantId }));
  }

  /** The member behind the proof-checked reader every fenced read goes through (ADR-177). */
  static authorizedFor(clickhouse: ClickHouseQueryClient): AuthorizedClickHouse {
    return new AuthorizedClickHouse({ resolveClient: () => Promise.resolve(clickhouse) });
  }

  static create(input: {
    clickhouse: ClickHouseQueryClient;
    tenantId: string;
  }): MemberTraceClickHouseClientRepository {
    return new MemberTraceClickHouseClientRepository(input.clickhouse, input.tenantId);
  }

  private constructor(
    private readonly clickhouse: ClickHouseQueryClient,
    private readonly tenantId: string,
  ) {}

  async query(input: {
    query: string;
    query_params?: Record<string, unknown>;
    format: "JSONEachRow";
    clickhouse_settings?: Record<string, string | number>;
    retryOnTimeout?: false;
    idBound?: IdBoundOptions;
  }): Promise<{ json(): Promise<unknown[]> }> {
    const result = await this.clickhouse.query<unknown>({
      tenantId: this.tenantId,
      sql: input.query,
      params: input.query_params ?? {},
      ...(input.clickhouse_settings ? { settings: input.clickhouse_settings } : {}),
      ...(input.retryOnTimeout === false ? { retryOnTimeout: false as const } : {}),
      ...(input.idBound ? { idBound: input.idBound } : {}),
    });
    return { json: async () => result.rows };
  }

  select(input: Parameters<ClickHouseColumns["select"]>[0]): Promise<string> {
    return this.clickhouse.columns({ tenantId: this.tenantId }).select(input);
  }

  async insert(input: {
    table: string;
    values: readonly unknown[];
    columns?: [string, ...string[]];
    format: "JSONEachRow";
    clickhouse_settings?: Record<string, string | number>;
  }): Promise<unknown> {
    return this.clickhouse.insert({
      tenantId: this.tenantId,
      table: input.table,
      rows: input.values as readonly Record<string, unknown>[],
      ...(input.columns ? { columns: input.columns } : {}),
      ...(input.clickhouse_settings ? { settings: input.clickhouse_settings } : {}),
    });
  }
}

/** The routed ClickHouse client as the registry hands it: one tenant-keyed resolution per call. */
export class ClickHouseTraceClientsRepository extends TraceClickHouse {
  static create(clickhouse: ClickHouseQueryClient): ClickHouseTraceClientsRepository {
    return new ClickHouseTraceClientsRepository(clickhouse);
  }

  private constructor(private readonly clickhouse: ClickHouseQueryClient) {
    super();
  }

  resolve(tenantId: string): Promise<TraceClickHouseClient> {
    return Promise.resolve(
      MemberTraceClickHouseClientRepository.create({ clickhouse: this.clickhouse, tenantId }),
    );
  }
}

/** A resolver a composition root hands over, as the TraceClickHouse the read repositories take. */
export class ResolverTraceClickHouse extends TraceClickHouse {
  private constructor(private readonly resolveClient: TraceClickHouseResolver) {
    super();
  }

  static create(resolveClient: TraceClickHouseResolver): ResolverTraceClickHouse {
    return new ResolverTraceClickHouse(resolveClient);
  }

  resolve(tenantId: string): Promise<TraceClickHouseClient> {
    return this.resolveClient(tenantId);
  }
}
