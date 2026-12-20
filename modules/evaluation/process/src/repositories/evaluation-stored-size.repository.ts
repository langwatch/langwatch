import { z } from "zod";

/** A ClickHouse target: the shared one names no organization, a private dataplane names its own. */
export type ClickHouseTarget = Readonly<{ organizationId?: string }>;

/** One `system.mutations` row for the materialisation of evaluation run sizes on one target. */
export const sizeMaterialisationSchema = z.object({
  mutationId: z.string(),
  isDone: z.boolean(),
  partsToDo: z.number().int().nonnegative(),
  /** Empty while the materialisation has not failed. */
  latestFailReason: z.string(),
});

export type SizeMaterialisation = z.infer<typeof sizeMaterialisationSchema>;

/**
 * Whether evaluation_runs stores `_size_bytes` on disk, per ClickHouse target. A part written
 * before goose 00032 recomputes it from Inputs and Details on every read, which the storage meter
 * cannot afford for a large tenant.
 */
export interface EvaluationStoredSizeRepository {
  /** The shared target, then each private dataplane this process routes to. */
  targets(): readonly ClickHouseTarget[];
  /** Active evaluation_runs parts on one target that do not store `_size_bytes`. */
  countPartsWithoutStoredSizes(input: ClickHouseTarget): Promise<number>;
  /** The target's materialisations of evaluation run sizes, newest first. */
  findSizeMaterialisations(input: ClickHouseTarget): Promise<SizeMaterialisation[]>;
  /** Starts storing `_size_bytes` in every evaluation_runs part on one target, as one mutation. */
  startSizeMaterialisation(input: ClickHouseTarget): Promise<void>;
}
