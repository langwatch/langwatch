import type {
  ResolvedRetention,
  RetentionCategory,
  RetroactiveMutationProgress,
} from "@langwatch/data-retention-contract";
import { z } from "zod";

/** One `system.mutations` row for the event log's keep-forever rewrite on one target. */
export const keepForeverRewriteSchema = z.object({
  mutationId: z.string(),
  isDone: z.boolean(),
  partsToDo: z.number().int().nonnegative(),
  /** Empty while the rewrite has not failed. */
  latestFailReason: z.string(),
  /** What ClickHouse says of a part it cancelled and runs again by itself; empty without one. */
  cancelledPartReason: z.string(),
});

export type KeepForeverRewrite = z.infer<typeof keepForeverRewriteSchema>;

/** A ClickHouse target: the shared one names no organization, a private dataplane names its own. */
export type ClickHouseTarget = Readonly<{ organizationId?: string }>;

/**
 * The rewrite of rows already captured. Backed by ClickHouse, which the process
 * resolves per tenant, so it is not part of the Postgres repository bundle.
 */
export interface RetroactiveRetentionRepository {
  /**
   * Rewrites the category's rows to exactly `newRetentionDays`. Answers every table covered; one
   * without a row to change gets no update. Refuses while a rewrite of the same rows is running.
   */
  triggerUpdate(input: {
    projectId: string;
    category: RetentionCategory;
    newRetentionDays: number;
  }): Promise<{ tables: string[] }>;
  /**
   * As `triggerUpdate`, but only lengthens: a stored row kept forever or already kept at least
   * `newRetentionDays` is left as it is. Refuses while a rewrite of the same rows is running.
   */
  raiseRetention(input: {
    projectId: string;
    category: RetentionCategory;
    newRetentionDays: number;
  }): Promise<{ tables: string[] }>;
  /** The most rewrites of any one table that one target has not finished, over every project. */
  countUnfinishedRewrites(input: ClickHouseTarget): Promise<number>;
  /**
   * The category's stored items older than `retentionDays` before `nowMs` that a rewrite to that
   * period would delete: rows kept forever or longer. `retentionDays` 0 counts none.
   */
  countPastRetention(input: {
    projectId: string;
    category: RetentionCategory;
    retentionDays: number;
    nowMs: number;
  }): Promise<number>;
  findMutationProgress(input: { projectId: string }): Promise<RetroactiveMutationProgress[]>;
  killMutation(input: { projectId: string; mutationId: string }): Promise<void>;
  /** The target a project's statements land on now; throws where the project has no known one. */
  getProjectTarget(input: { projectId: string }): Promise<ClickHouseTarget>;
  /** The shared target, then each private dataplane this process routes to. */
  keepForeverTargets(): readonly ClickHouseTarget[];
  /** The event log's keep-forever rewrites on one target, newest first. */
  findKeepForeverRewrites(input: ClickHouseTarget): Promise<KeepForeverRewrite[]>;
  /** Re-stamps every never-expiring event-log row on one target to be kept forever. */
  startKeepForeverRewrite(input: ClickHouseTarget): Promise<void>;
  /** The id indexes among `indexes` that retention governs and the target already holds. */
  findHeldIdIndexes(input: ClickHouseTarget & { indexes: readonly string[] }): Promise<string[]>;
  /** The tenants with rows in any of the named id indexes on one target. */
  findIdIndexTenantIds(input: ClickHouseTarget & { indexes: readonly string[] }): Promise<string[]>;
  /**
   * Raises the named id indexes' rows on one target to each tenant's retention, never lowering
   * one; a tenant missing from `retentionByTenant` is left as it is. Answers the tables raised.
   */
  raiseIdIndexRetention(
    input: ClickHouseTarget & {
      indexes: readonly string[];
      retentionByTenant: ReadonlyMap<string, ResolvedRetention>;
    },
  ): Promise<string[]>;
}
