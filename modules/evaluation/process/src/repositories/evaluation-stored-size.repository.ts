import { z } from "zod";

/** A ClickHouse target: the shared one names no organization, a private dataplane names its own. */
export type ClickHouseTarget = Readonly<{ organizationId?: string }>;

/** One evaluation_runs partition on one target. */
export type PartitionTarget = ClickHouseTarget & Readonly<{ partitionId: string }>;

/** One `system.mutations` row for the materialisation of evaluation run sizes in one partition. */
export const sizeMaterialisationSchema = z.object({
  mutationId: z.string(),
  isDone: z.boolean(),
  partsToDo: z.number().int().nonnegative(),
  /** Empty while the materialisation has not failed. */
  latestFailReason: z.string(),
  /** What ClickHouse says of a part it cancelled and runs again by itself; empty without one. */
  cancelledPartReason: z.string(),
});

export type SizeMaterialisation = z.infer<typeof sizeMaterialisationSchema>;

/**
 * An evaluation_runs partition holding active parts that do not store `_size_bytes`. `parts` and
 * `bytesOnDisk` cover every active part, since the materialisation touches the whole partition;
 * Compact parts keep all columns in one file, so their bytes are rewritten in full.
 */
export const unstoredPartitionSchema = z.object({
  partitionId: z.string(),
  parts: z.number().int().nonnegative(),
  unstoredParts: z.number().int().nonnegative(),
  bytesOnDisk: z.number().nonnegative(),
  compactBytesOnDisk: z.number().nonnegative(),
});

export type UnstoredPartition = z.infer<typeof unstoredPartitionSchema>;

/**
 * Whether evaluation_runs stores `_size_bytes` on disk, per ClickHouse target and partition. A part
 * written before goose 00032 recomputes it from Inputs and Details on every read, which the
 * storage meter cannot afford for a large tenant.
 */
export interface EvaluationStoredSizeRepository {
  /** The shared target, then each private dataplane this process routes to. */
  targets(): readonly ClickHouseTarget[];
  /** The target's partitions with active parts that do not store `_size_bytes`, oldest first. */
  findUnstoredPartitions(input: ClickHouseTarget): Promise<UnstoredPartition[]>;
  /** The partition's materialisations of evaluation run sizes, newest first. */
  findSizeMaterialisations(input: PartitionTarget): Promise<SizeMaterialisation[]>;
  /** Starts storing `_size_bytes` in every part of one evaluation_runs partition. */
  startSizeMaterialisation(input: PartitionTarget): Promise<void>;
}
