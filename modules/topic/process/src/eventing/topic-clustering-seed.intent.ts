import { createLogger } from "@langwatch/observability";

import type { LegacyImportTopicClusteringMigration } from "../migrations/legacy-import.topic-clustering.migration.ts";

const logger = createLogger("langwatch:topic-clustering:seed");

export type TopicClusteringSeeds = Pick<
  LegacyImportTopicClusteringMigration,
  "seedTopicModelHistory"
>;

/** A failed topic-model pass is logged and the next wake retries it, as main's next boot did. */
export function runTopicModelSeed(seeds: TopicClusteringSeeds): () => Promise<void> {
  return async (): Promise<void> => {
    try {
      await seeds.seedTopicModelHistory();
    } catch (error) {
      logger.error({ error }, "Topic model seed pass failed; the next wake retries");
    }
  };
}
