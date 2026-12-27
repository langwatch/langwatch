/**
 * Private persistence capability for the topic-model seed and the move to an online evaluation:
 * the topic rows to seed, the seed's ownership check and what the daily clustering spent.
 */

import type { Instant } from "@langwatch/time";

/** A full pre-ownership Topic row, recorded onto the stream by the seed. */
export interface TopicClusteringSeedTopicRow {
  id: string;
  name: string;
  parentId: string | null;
  embeddingsModel: string;
  centroid: number[];
  p95Distance: number;
  automaticallyGenerated: boolean;
  createdAt: Instant;
}

export abstract class TopicClusteringRepository {
  /** The most the daily clustering spent in one UTC day since `sinceMs`; 0 with no cost rows. */
  abstract findMaxDailyClusteringSpend(params: {
    projectId: string;
    sinceMs: number;
  }): Promise<number>;

  /**
   * The projection cursor row, when the stream already owns this project's
   * topic model: the seed's ownership check, and the time of the last folded record.
   */
  abstract findTopicModelCursor(
    projectId: string,
  ): Promise<{ id: string; occurredAtMs: number } | null>;

  /** A project's full pre-ownership Topic rows, for the seed event. */
  abstract findSeedTopicRows(projectId: string): Promise<TopicClusteringSeedTopicRow[]>;

  // One page of projects that hold pre-ownership Topic rows (keyset paging O(1) per page).
  // Pages the GLOBAL `Project` model filtered by `topics: { some }` EXISTS filter.
  abstract findProjectsWithTopicsPage(params: {
    afterId: string | null;
    take: number;
  }): Promise<{ id: string }[]>;

  /** The subset that already has a topic-model cursor row. */
  abstract findOwnedTopicModelProjectIds(projectIds: string[]): Promise<string[]>;
}
