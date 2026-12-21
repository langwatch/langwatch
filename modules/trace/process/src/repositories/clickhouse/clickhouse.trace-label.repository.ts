import type { ClickHouseQueryClient } from "@langwatch/clickhouse-client";

import { TraceLabelRepository } from "../../features/label/repositories/trace-label.repository.ts";
import type { TraceLabelRow } from "../../features/label/rules/trace-label.rules.ts";

const TABLE = "trace_labels" as const;

type StoredRow = {
  label: string;
  source: string;
  removed: string | number;
  updatedAt: string | number;
  retentionDays: string | number;
};

/** `trace_labels`, one tenant at a time. */
export class ClickHouseTraceLabelRepository extends TraceLabelRepository {
  readonly #clickhouse: ClickHouseQueryClient;

  private constructor(clickhouse: ClickHouseQueryClient) {
    super();
    this.#clickhouse = clickhouse;
  }

  static create(clickhouse: ClickHouseQueryClient): ClickHouseTraceLabelRepository {
    return new ClickHouseTraceLabelRepository(clickhouse);
  }

  async insertRows({
    tenantId,
    rows,
    retentionDays,
  }: {
    tenantId: string;
    rows: readonly TraceLabelRow[];
    retentionDays: number;
  }): Promise<void> {
    if (rows.length === 0) return;
    await this.#clickhouse.insert({
      tenantId,
      table: TABLE,
      rows: rows.map((row) => ({
        TenantId: row.tenantId,
        TraceId: row.traceId,
        Label: row.label,
        Source: row.source,
        Removed: row.removed ? 1 : 0,
        UpdatedAt: chDateTime(row.updatedAt),
        _retention_days: retentionDays,
      })),
    });
  }

  async findRows({
    tenantId,
    traceId,
  }: {
    tenantId: string;
    traceId: string;
  }): Promise<TraceLabelRow[]> {
    const result = await this.#clickhouse.query<StoredRow>({
      tenantId,
      table: TABLE,
      sql: `
        SELECT
          Label AS label,
          Source AS source,
          Removed AS removed,
          toUnixTimestamp64Milli(UpdatedAt) AS updatedAt,
          _retention_days AS retentionDays
        FROM ${TABLE}
        WHERE TenantId = {tenantId:String}
          AND TraceId = {traceId:String}
      `,
      params: { tenantId, traceId },
    });
    return result.rows.map((row) => ({
      tenantId,
      traceId,
      label: row.label,
      source: row.source,
      removed: Number(row.removed) === 1,
      updatedAt: Number(row.updatedAt),
      retentionDays: Number(row.retentionDays),
    }));
  }
}

/** DateTime64(3) as the server's basic text form, in UTC. */
function chDateTime(epochMs: number): string {
  return new Date(epochMs).toISOString().replace("T", " ").replace("Z", "");
}
