import { TRACE_ORIGIN_COLUMN } from "@langwatch/trace-contract";

import { TraceOriginColumnRepository } from "../trace-origin-column.repository.ts";
import type { TraceClickHouseResolver } from "./clickhouse.trace-member-client.repository.ts";

/** Origin as `ClickHouseColumns` selects it: the bare name only while the target has it. */
const ORIGIN_SELECT = { table: "trace_summaries", columns: { [TRACE_ORIGIN_COLUMN]: "''" } };
const PRESENT = `\`${TRACE_ORIGIN_COLUMN}\``;

/**
 * Asks the target's cached column list (NO-HOLDS, refreshed every 30 s) rather than a query, so a
 * search on a target goose has not reached yet reads the map instead of failing. A list that
 * cannot be read counts as present: the search then fails as it would have.
 */
export class ClickHouseTraceOriginColumnRepository extends TraceOriginColumnRepository {
  readonly #resolveClient: TraceClickHouseResolver;

  private constructor(resolveClient: TraceClickHouseResolver) {
    super();
    this.#resolveClient = resolveClient;
  }

  static create({
    resolveClient,
  }: {
    resolveClient: TraceClickHouseResolver;
  }): ClickHouseTraceOriginColumnRepository {
    return new ClickHouseTraceOriginColumnRepository(resolveClient);
  }

  async hasOriginColumn({ tenantId }: { tenantId: string }): Promise<boolean> {
    const client = await this.#resolveClient(tenantId).catch(() => undefined);
    const list = await client?.select?.(ORIGIN_SELECT).catch(() => undefined);
    return list === undefined || list === PRESENT;
  }
}
