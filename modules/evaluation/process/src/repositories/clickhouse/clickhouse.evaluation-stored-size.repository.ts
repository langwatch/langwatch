import {
  CANCELLED_PART_SQL,
  type ClickHouseQueryClient,
  FAIL_REASON_SQL,
} from "@langwatch/clickhouse-client";
import { z } from "zod";

import {
  type ClickHouseTarget,
  type EvaluationStoredSizeRepository,
  type PartitionTarget,
  sizeMaterialisationSchema,
  type SizeMaterialisation,
  unstoredPartitionSchema,
  type UnstoredPartition,
} from "../evaluation-stored-size.repository.ts";

const TABLE = "evaluation_runs";
const SIZE_COLUMN = "_size_bytes";
/** Partition ids come from system.parts; anything else never reaches an ALTER statement. */
const PARTITION_ID = /^[A-Za-z0-9_-]+$/;

const materialisationRowsSchema = z.array(
  z
    .object({
      mutationId: z.string(),
      isDone: z.number(),
      partsToDo: z.number(),
      latestFailReason: z.string(),
      cancelledPartReason: z.string(),
    })
    .transform((row) => sizeMaterialisationSchema.parse({ ...row, isDone: row.isDone === 1 })),
);

const partitionRowsSchema = z.array(
  z
    .object({
      partitionId: z.string(),
      parts: z.number(),
      unstoredParts: z.number(),
      bytesOnDisk: z.string(),
      compactBytesOnDisk: z.string(),
    })
    .transform((row) =>
      unstoredPartitionSchema.parse({
        ...row,
        bytesOnDisk: Number(row.bytesOnDisk),
        compactBytesOnDisk: Number(row.compactBytesOnDisk),
      }),
    ),
);

/** Reads and starts the evaluation_runs size materialisation, one partition at a time. */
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

  async findUnstoredPartitions(input: ClickHouseTarget): Promise<UnstoredPartition[]> {
    const { rows } = await this.clickhouse.query<unknown>({
      tenantId: "",
      ...input,
      table: "system.parts",
      kind: "read",
      sql: `
        WITH unstored AS (
          SELECT name
          FROM system.parts_columns
          WHERE database = currentDatabase()
            AND table = {table:String}
            AND active
          GROUP BY name
          HAVING countIf(column = {column:String}) = 0
        )
        SELECT
          partition_id AS partitionId,
          toUInt32(count()) AS parts,
          toUInt32(countIf(name IN unstored)) AS unstoredParts,
          toString(sum(bytes_on_disk)) AS bytesOnDisk,
          toString(sumIf(bytes_on_disk, part_type = 'Compact')) AS compactBytesOnDisk
        FROM system.parts
        WHERE database = currentDatabase()
          AND table = {table:String}
          AND active
        GROUP BY partition_id
        HAVING unstoredParts > 0
        ORDER BY partition_id
      `,
      params: { table: TABLE, column: SIZE_COLUMN },
      // A part's stored columns belong to the shared table, which no tenant owns.
      SKIP_TENANT_CHECK: true,
    });
    return partitionRowsSchema.parse(rows);
  }

  async findSizeMaterialisations(input: PartitionTarget): Promise<SizeMaterialisation[]> {
    const { partitionId, ...target } = input;
    const { rows } = await this.clickhouse.query<unknown>({
      tenantId: "",
      ...target,
      table: "system.mutations",
      kind: "read",
      sql: `
        SELECT
          mutation_id AS mutationId,
          is_done AS isDone,
          toUInt32(parts_to_do) AS partsToDo,
          ${FAIL_REASON_SQL} AS latestFailReason,
          ${CANCELLED_PART_SQL} AS cancelledPartReason
        FROM system.mutations
        WHERE database = currentDatabase()
          AND table = {table:String}
          AND has(extractAll(command, 'MATERIALIZE COLUMN ([A-Za-z0-9_]+)'), {column:String})
          AND has(extractAll(command, 'IN PARTITION ID \\'([^\\']+)\\''), {partitionId:String})
        ORDER BY create_time DESC
      `,
      params: { table: TABLE, column: SIZE_COLUMN, partitionId },
      // A materialisation is a partition mutation on one target, which no tenant owns.
      SKIP_TENANT_CHECK: true,
    });
    return materialisationRowsSchema.parse(rows);
  }

  async startSizeMaterialisation(input: PartitionTarget): Promise<void> {
    const { partitionId, ...target } = input;
    if (!PARTITION_ID.test(partitionId)) {
      throw new Error(`Refusing to materialise ${TABLE} sizes in partition id "${partitionId}"`);
    }
    await this.clickhouse.command({
      tenantId: "",
      ...target,
      table: TABLE,
      kind: "write",
      sql: `ALTER TABLE ${TABLE} MATERIALIZE COLUMN ${SIZE_COLUMN} IN PARTITION ID '${partitionId}'`,
      // Storing a column in one partition's parts is a mutation on one target, which no tenant
      // owns.
      SKIP_TENANT_CHECK: true,
    });
  }
}
