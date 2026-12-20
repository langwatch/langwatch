import type { ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import { z } from "zod";

import {
  type ClickHouseTarget,
  type EvaluationStoredSizeRepository,
  sizeMaterialisationSchema,
  type SizeMaterialisation,
} from "../evaluation-stored-size.repository.ts";

const TABLE = "evaluation_runs";
const SIZE_COLUMN = "_size_bytes";

const materialisationRowsSchema = z.array(
  z
    .object({
      mutationId: z.string(),
      isDone: z.number(),
      partsToDo: z.number(),
      latestFailReason: z.string(),
    })
    .transform((row) => sizeMaterialisationSchema.parse({ ...row, isDone: row.isDone === 1 })),
);

const partCountSchema = z.array(z.object({ parts: z.number().int().nonnegative() }));

/** Reads and starts the evaluation_runs size materialisation on each ClickHouse target. */
export class ClickHouseEvaluationStoredSizeRepository implements EvaluationStoredSizeRepository {
  static create(options: {
    clickhouse: ClickHouseQueryClient;
  }): ClickHouseEvaluationStoredSizeRepository {
    return new ClickHouseEvaluationStoredSizeRepository(options.clickhouse);
  }

  private constructor(private readonly clickhouse: ClickHouseQueryClient) {}

  targets(): readonly ClickHouseTarget[] {
    return [
      {},
      ...[...this.clickhouse.privateRoutes().keys()].map((organizationId) => ({ organizationId })),
    ];
  }

  async countPartsWithoutStoredSizes(input: ClickHouseTarget): Promise<number> {
    const { rows } = await this.clickhouse.query<unknown>({
      tenantId: "",
      ...input,
      table: "system.parts_columns",
      kind: "read",
      sql: `
        SELECT toUInt32(count()) AS parts
        FROM (
          SELECT name
          FROM system.parts_columns
          WHERE database = currentDatabase()
            AND table = {table:String}
            AND active
          GROUP BY name
          HAVING countIf(column = {column:String}) = 0
        )
      `,
      params: { table: TABLE, column: SIZE_COLUMN },
      // A part's stored columns belong to the shared table, which no tenant owns.
      SKIP_TENANT_CHECK: true,
    });
    return partCountSchema.parse(rows)[0]?.parts ?? 0;
  }

  async findSizeMaterialisations(input: ClickHouseTarget): Promise<SizeMaterialisation[]> {
    const { rows } = await this.clickhouse.query<unknown>({
      tenantId: "",
      ...input,
      table: "system.mutations",
      kind: "read",
      sql: `
        SELECT
          mutation_id AS mutationId,
          is_done AS isDone,
          toUInt32(parts_to_do) AS partsToDo,
          latest_fail_reason AS latestFailReason
        FROM system.mutations
        WHERE database = currentDatabase()
          AND table = {table:String}
          AND has(extractAll(command, 'MATERIALIZE COLUMN ([A-Za-z0-9_]+)'), {column:String})
          AND position(command, 'IN PARTITION') = 0
        ORDER BY create_time DESC
      `,
      params: { table: TABLE, column: SIZE_COLUMN },
      // A materialisation is a whole-table mutation on one target, which no tenant owns.
      SKIP_TENANT_CHECK: true,
    });
    return materialisationRowsSchema.parse(rows);
  }

  async startSizeMaterialisation(input: ClickHouseTarget): Promise<void> {
    await this.clickhouse.command({
      tenantId: "",
      ...input,
      table: TABLE,
      kind: "write",
      sql: `ALTER TABLE ${TABLE} MATERIALIZE COLUMN ${SIZE_COLUMN}`,
      // Storing a column in every part is a whole-table mutation on one target, which no tenant
      // owns.
      SKIP_TENANT_CHECK: true,
    });
  }
}
