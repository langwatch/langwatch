/**
 * @vitest-environment node
 * The contract every topic backend answers the same way, run against each
 * reachable backend — the memory tier always, Postgres joining as a second
 * row when this package declares that datastore.
 */
import { createTenantId, InMemoryProcessStore, type StoredProjection } from "@langwatch/eventing";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import type { ProjectedTopic, TopicModelData } from "../../eventing/topic-model.projection.ts";
import { MemoryTopicRepositories } from "../memory/memory.topic.repositories.ts";
import type { TopicRepositories } from "../topic.repositories.ts";

const backends: readonly { name: string; create: () => TopicRepositories }[] = [
  {
    name: "memory",
    create: () =>
      MemoryTopicRepositories.create({ processStore: InMemoryProcessStore.createForTesting() }),
  },
];

const PROJECT_ID = "project-1";

/** A stored topic model: one topic and its subtopic, folded from a record at `occurredAt`. */
function foldedModel(occurredAt: number): StoredProjection<TopicModelData> {
  const topic = (id: string, parentId: string | null, firstRecordedAt: number): ProjectedTopic => ({
    id,
    name: `Topic ${id}`,
    parentId,
    embeddingsModel: "text-embedding-3-small",
    centroid: [0.25, -0.5],
    p95Distance: 0.4,
    automaticallyGenerated: true,
    firstRecordedAt,
    recordedByEventId: "event-1",
  });
  return {
    state: {
      ProjectId: PROJECT_ID,
      Topics: [topic("topic-1", null, occurredAt - 5_000), topic("sub-1", "topic-1", occurredAt)],
      CreatedAt: occurredAt,
      UpdatedAt: occurredAt,
      LastEventOccurredAt: occurredAt,
    },
    cursor: { acceptedAt: occurredAt + 10, eventId: "event-1" },
    occurredAt,
    createdAt: occurredAt,
    updatedAt: occurredAt,
    version: "v1",
  };
}

describe.each(backends)("given the $name topic backend", ({ create }) => {
  describe("when the clustering ledger is read back", () => {
    it("answers with nothing for a project no cost was recorded against", async () => {
      const repositories = create();

      await expect(repositories.clustering.findModelTopics(PROJECT_ID)).resolves.toEqual([]);
      await expect(repositories.clustering.findModelSubtopics(PROJECT_ID)).resolves.toEqual([]);
      await expect(repositories.clustering.findSeedTopicRows(PROJECT_ID)).resolves.toEqual([]);
    });

    it("records a clustering cost without answering it as a topic row", async () => {
      const repositories = create();

      await repositories.clustering.recordClusteringCost({
        projectId: PROJECT_ID,
        amount: 0.42,
        currency: "USD",
        tracesCount: 120,
        topicsCount: 8,
        subtopicsCount: 24,
        isIncremental: true,
      });

      await expect(repositories.clustering.findTopicIndexRows(PROJECT_ID)).resolves.toEqual([]);
    });
  });

  describe("when a project the module never saw is asked about", () => {
    it("answers that the project is absent rather than throwing", async () => {
      const repositories = create();

      await expect(repositories.clustering.findProject("project-absent")).resolves.toBeNull();
      await expect(
        repositories.clustering.findTopicModelCursor("project-absent"),
      ).resolves.toBeNull();
    });

    it("leaves an unknown project out of the owned subset", async () => {
      const repositories = create();

      await expect(
        repositories.clustering.findOwnedTopicModelProjectIds(["project-absent"]),
      ).resolves.toEqual([]);
    });

    it("pages no projects when none hold topics or are eligible", async () => {
      const repositories = create();

      await expect(
        repositories.clustering.findProjectsWithTopicsPage({ afterId: null, take: 10 }),
      ).resolves.toEqual([]);
      await expect(
        repositories.clustering.findEligibleProjectsPage({ afterId: null, take: 10 }),
      ).resolves.toEqual([]);
    });
  });

  describe("when the topic model store saves a folded record", () => {
    it("answers the record's time as the cursor and its topics as the clustering rows", async () => {
      const repositories = create();
      const occurredAt = Date.UTC(2026, 8, 15, 9, 0);

      await repositories.topicModel.store(foldedModel(occurredAt), {
        aggregateId: PROJECT_ID,
        tenantId: createTenantId(PROJECT_ID),
      });

      await expect(repositories.clustering.findTopicModelCursor(PROJECT_ID)).resolves.toEqual({
        id: expect.any(String),
        occurredAtMs: occurredAt,
      });
      await expect(repositories.clustering.findTopicIndexRows(PROJECT_ID)).resolves.toEqual([
        {
          id: "topic-1",
          parentId: null,
          createdAt: Temporal.Instant.fromEpochMilliseconds(occurredAt - 5_000),
        },
        {
          id: "sub-1",
          parentId: "topic-1",
          createdAt: Temporal.Instant.fromEpochMilliseconds(occurredAt),
        },
      ]);
      const row = (id: string, parentId: string | null) => ({
        id,
        name: `Topic ${id}`,
        centroid: [0.25, -0.5],
        p95Distance: 0.4,
        parentId,
      });
      await expect(repositories.clustering.findModelTopics(PROJECT_ID)).resolves.toEqual([
        row("topic-1", null),
      ]);
      await expect(repositories.clustering.findModelSubtopics(PROJECT_ID)).resolves.toEqual([
        row("sub-1", "topic-1"),
      ]);
    });

    it("moves the cursor to the latest record's time, even an older one", async () => {
      const repositories = create();
      const context = { aggregateId: PROJECT_ID, tenantId: createTenantId(PROJECT_ID) };

      await repositories.topicModel.store(foldedModel(Date.UTC(2026, 11, 3)), context);
      await repositories.topicModel.store(foldedModel(Date.UTC(2026, 8, 15)), context);

      await expect(repositories.clustering.findTopicModelCursor(PROJECT_ID)).resolves.toEqual({
        id: expect.any(String),
        occurredAtMs: Date.UTC(2026, 8, 15),
      });
    });
  });

  describe("when the read surface is asked for a project with no rows", () => {
    it("answers with no topics, no names, no status and no run history", async () => {
      const repositories = create();

      await expect(repositories.topics.findAll({ projectId: PROJECT_ID })).resolves.toEqual([]);
      await expect(
        repositories.topics.findNamesByIds({ projectIds: [PROJECT_ID], ids: ["topic-1"] }),
      ).resolves.toEqual(new Map());
      await expect(
        repositories.topics.findClusteringStatus({ projectId: PROJECT_ID }),
      ).resolves.toEqual({ projection: null });
      await expect(
        repositories.topics.findClusteringRunHistory({ projectId: PROJECT_ID }),
      ).resolves.toEqual([]);
    });
  });
});
