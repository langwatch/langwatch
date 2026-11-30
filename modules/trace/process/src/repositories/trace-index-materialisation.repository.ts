import type { IdIndexFillTarget } from "@langwatch/clickhouse-client";
import { z } from "zod";

/** One `system.mutations` row for a materialisation the trace module waits on. */
export const materialisationMutationSchema = z.object({
  mutationId: z.string(),
  isDone: z.boolean(),
  partsToDo: z.number().int().nonnegative(),
  /** Empty while the mutation has not failed. */
  latestFailReason: z.string(),
});

export type MaterialisationMutation = z.infer<typeof materialisationMutationSchema>;

/** The `trace_analytics` columns goose 00126 copies out of `Attributes`, in its order. */
export const ANALYTICS_METADATA_COLUMNS = [
  "MetadataOutputAction",
  "MetadataOutcome",
  "MetadataSentToReview",
  "MetadataDocumentType",
  "MetadataFlow",
  "MetadataLanguage",
  "MetadataSegment",
  "MetadataTeam",
  "MetadataTopic",
] as const;

/** One ClickHouse server a whole-table materialisation runs on: `shared`, or one private URL. */
export type MaterialisationTarget = IdIndexFillTarget;

/**
 * The shared ClickHouse target's progress materialising goose 00103's `idx_updated_at` and
 * goose 00126's metadata columns, and every target's for goose 00137's Origin column.
 */
export abstract class TraceIndexMaterialisationRepository {
  /** Newest first; empty once ClickHouse pruned the finished mutation, or before one was issued. */
  abstract findUpdatedAtIndexMutations(): Promise<MaterialisationMutation[]>;
  /** Starts the materialisation again; a no-op on a table without the index. */
  abstract materialiseUpdatedAtIndex(): Promise<void>;
  /** Newest first, as for the index: mutations whose command stores all nine metadata columns. */
  abstract findAnalyticsMetadataColumnMutations(): Promise<MaterialisationMutation[]>;
  /** Active `trace_analytics` parts that do not yet store every metadata column on disk. */
  abstract countPartsMissingAnalyticsMetadataColumns(): Promise<number>;
  /** Starts storing the metadata columns in every part again, as one mutation. */
  abstract materialiseAnalyticsMetadataColumns(): Promise<void>;
  /** The shared target first, then one per private ClickHouse URL. */
  abstract originColumnTargets(): readonly MaterialisationTarget[];
  /** Newest first: the target's mutations whose command stores trace_summaries' Origin column. */
  abstract findOriginColumnMutations(input: {
    target: MaterialisationTarget;
  }): Promise<MaterialisationMutation[]>;
  /** The target's active `trace_summaries` parts that do not yet store Origin on disk. */
  abstract countPartsMissingOriginColumn(input: { target: MaterialisationTarget }): Promise<number>;
  /** Starts storing Origin in every part of the target's `trace_summaries`, as one mutation. */
  abstract materialiseOriginColumn(input: { target: MaterialisationTarget }): Promise<void>;
}
