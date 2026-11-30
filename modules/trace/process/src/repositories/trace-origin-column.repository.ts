/** Whether a tenant's ClickHouse target has trace_summaries' Origin column (goose 00137) yet. */
export abstract class TraceOriginColumnRepository {
  /** True once the target's column list names Origin, or when that list cannot be read. */
  abstract hasOriginColumn(input: { tenantId: string }): Promise<boolean>;
}
