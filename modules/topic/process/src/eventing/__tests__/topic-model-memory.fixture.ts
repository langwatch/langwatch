import { StateProjectionExecutor } from "@langwatch/eventing";
import { generate } from "@langwatch/ksuid";
import {
  TOPIC_CLUSTERING_EVENT_TYPES,
  TOPIC_CLUSTERING_EVENT_VERSIONS,
} from "@langwatch/topic-contract";

import { LegacyImportTopicClusteringMigration } from "../../migrations/legacy-import.topic-clustering.migration.ts";
import { MemoryTopicClusteringClaimRepository } from "../../repositories/memory/memory.topic-clustering-claim.repository.ts";
import { MemoryTopicClusteringRepository } from "../../repositories/memory/memory.topic-clustering.repository.ts";
import { MemoryTopicModelProjectionRepository } from "../../repositories/memory/memory.topic-model-projection.repository.ts";
import { TopicMemoryStore } from "../../repositories/memory/topic-memory.store.ts";
import { EventingTopicClusteringCommandsService } from "../../services/topic-clustering-commands.service.ts";
import { TopicClusteringTopicsRecordedEventSchema } from "../topic-clustering.events.ts";
import { TopicModelFoldProjection } from "../topic-model.projection.ts";

type RecordTopicsInput = Parameters<EventingTopicClusteringCommandsService["recordTopics"]>[0];

/**
 * The topic pipeline's record path over memory rows: each `recordTopics` becomes its event,
 * folded in log order by the real topic-model projection.
 */
export function topicPipelineOverMemory({
  memory = TopicMemoryStore.create(),
}: { memory?: TopicMemoryStore } = {}) {
  const repository = MemoryTopicClusteringRepository.create(memory);
  const projection = TopicModelFoldProjection.create({
    store: MemoryTopicModelProjectionRepository.create(memory),
  });
  const executor = new StateProjectionExecutor();
  let acceptedAt = 0;

  const commands = EventingTopicClusteringCommandsService.create();
  commands.connect({
    recordTopics: {
      send: async (input: RecordTopicsInput) => {
        acceptedAt = Math.max(Date.now(), acceptedAt + 1);
        const event = TopicClusteringTopicsRecordedEventSchema.parse({
          id: generate("event").toString(),
          aggregateId: input.tenantId,
          aggregateType: "topic_clustering",
          tenantId: input.tenantId,
          createdAt: acceptedAt,
          occurredAt: input.occurredAt,
          type: TOPIC_CLUSTERING_EVENT_TYPES.TOPICS_RECORDED,
          version: TOPIC_CLUSTERING_EVENT_VERSIONS.TOPICS_RECORDED,
          data: {
            mode: input.mode,
            source: input.source,
            dedupeKey: input.dedupeKey,
            topics: input.topics,
          },
        });
        await executor.execute({
          projection,
          events: [event],
          context: { aggregateId: event.aggregateId, tenantId: event.tenantId },
        });
      },
    },
  });

  const migration = LegacyImportTopicClusteringMigration.create({
    repository,
    claims: MemoryTopicClusteringClaimRepository.create(),
    commands,
  });

  return { memory, repository, commands, migration };
}
