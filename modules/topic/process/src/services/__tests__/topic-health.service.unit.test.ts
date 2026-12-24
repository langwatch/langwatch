/** @see modules/topic/specs/topic-health.feature */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Topic } from "@langwatch/topic-contract";
import type {
  TraceApi,
  TraceTopicLabelCounts,
  TraceTopicLabelCountsInput,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { MemoryTopicRepository } from "../../repositories/memory/memory.topic.repository.ts";
import {
  TopicMemoryStore,
  type MemoryTopicProject,
} from "../../repositories/memory/topic-memory.store.ts";
import type { TopicClusteringStatusRecord } from "../../repositories/topic.repository.ts";
import { TopicHealthService } from "../topic-health.service.ts";
import { TopicService } from "../topic.service.ts";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-11-02T10:00:00Z");
const WINDOW_START = NOW - 7 * WEEK_MS;

const topic = (id: string, parentId: string | null = null): Topic => ({
  id,
  name: `secret name of ${id}`,
  parentId,
  automaticallyGenerated: true,
});

const projection = (
  over: Partial<NonNullable<TopicClusteringStatusRecord["projection"]>> = {},
): NonNullable<TopicClusteringStatusRecord["projection"]> => ({
  lastRequestedAt: null,
  lastRequestTrigger: null,
  lastRunAt: null,
  lastRunOutcome: null,
  lastRunMode: null,
  lastRunSkippedReason: null,
  lastRunErrorCode: null,
  lastRunErrorUserActionable: false,
  lastRunTracesProcessed: 0,
  lastRunTopicsCount: 0,
  lastRunSubtopicsCount: 0,
  inProgressRunId: null,
  inProgressStartedAt: null,
  occurredAt: NOW - WEEK_MS,
  ...over,
});

const COUNTS: TraceTopicLabelCounts = {
  windowStartMs: WINDOW_START,
  windowEndMs: NOW,
  weeks: [
    { weekStartMs: WINDOW_START, resolved: 3, dangling: 2, empty: 1, unlabelled: 4 },
    { weekStartMs: WINDOW_START + WEEK_MS, resolved: 5, dangling: 0, empty: 2, unlabelled: 1 },
  ],
};

/** The real topic read over the memory repository; trace is the only stand-in. */
function serviceWith({
  projects,
  readTopicLabelCounts = async () => COUNTS,
}: {
  projects: Record<string, Partial<MemoryTopicProject>>;
  readTopicLabelCounts?: TraceApi["readTopicLabelCounts"];
}) {
  const store = TopicMemoryStore.create(
    new Map(
      Object.entries(projects).map(([projectId, seeded]) => [
        projectId,
        { topics: [], clusteringStatus: null, clusteringRunHistory: [], ...seeded },
      ]),
    ),
  );
  const topics = TopicService.create({
    repository: MemoryTopicRepository.create(store),
    schedule: { findNextWakeAt: async () => null },
    now: () => NOW,
  });
  const labelAsks: TraceTopicLabelCountsInput[] = [];
  const service = TopicHealthService.create({
    topics,
    traces: createApiFixture<TraceApi>({
      readTopicLabelCounts: async (input) => {
        labelAsks.push(input);
        return readTopicLabelCounts(input);
      },
    }),
  });
  return { service, labelAsks };
}

describe("TopicHealthService", () => {
  describe("given a project storing two topics and one subtopic", () => {
    /** @scenario "Topic health counts the stored topics and classifies the labels against them" */
    it("counts them, asks trace against exactly those ids and answers no name", async () => {
      const { service, labelAsks } = serviceWith({
        projects: {
          "project-1": { topics: [topic("topic-a"), topic("topic-b"), topic("sub-a", "topic-a")] },
        },
      });

      const [health] = await service.findHealth({ projectIds: ["project-1"] });

      expect(labelAsks).toEqual([
        { projectId: "project-1", topicIds: ["topic-a", "topic-b"], subtopicIds: ["sub-a"] },
      ]);
      expect(health).toEqual({
        projectId: "project-1",
        topics: 2,
        subtopics: 1,
        windowStartMs: WINDOW_START,
        windowEndMs: NOW,
        labels: { resolved: 8, dangling: 2, empty: 3, unlabelled: 5 },
        weeks: COUNTS.weeks,
        lastRunAt: null,
        lastRunOutcome: null,
        lastRunMode: null,
        lastRunErrorCode: null,
        isRunInProgress: false,
      });
      expect(JSON.stringify(health)).not.toContain("secret name");
    });

    it("answers every asked project in the order asked, one that stores nothing as zeros", async () => {
      const { service } = serviceWith({
        projects: { "project-1": { topics: [topic("topic-a")] } },
      });

      const answered = await service.findHealth({ projectIds: ["project-2", "project-1"] });

      expect(answered.map((row) => [row.projectId, row.topics])).toEqual([
        ["project-2", 0],
        ["project-1", 1],
      ]);
    });
  });

  describe("given a project whose last run failed while another runs", () => {
    /** @scenario "Topic health carries the last clustering run's state" */
    it("answers the run's time, outcome, mode, error code and whether one is running", async () => {
      const { service } = serviceWith({
        projects: {
          "project-1": {
            clusteringStatus: projection({
              lastRunAt: NOW - 60_000,
              lastRunOutcome: "failed",
              lastRunMode: "incremental",
              lastRunErrorCode: "clustering_service_unavailable",
              inProgressRunId: "run-2",
              inProgressStartedAt: NOW - 1_000,
            }),
          },
        },
      });

      const [health] = await service.findHealth({ projectIds: ["project-1"] });

      expect(health).toMatchObject({
        lastRunAt: NOW - 60_000,
        lastRunOutcome: "failed",
        lastRunMode: "incremental",
        lastRunErrorCode: "clustering_service_unavailable",
        isRunInProgress: true,
      });
    });
  });

  describe("given a page of many projects", () => {
    it("reads at most four projects' labels at a time", async () => {
      let inFlight = 0;
      let most = 0;
      const projectIds = Array.from({ length: 10 }, (_, index) => `project-${index}`);
      const { service, labelAsks } = serviceWith({
        projects: {},
        readTopicLabelCounts: async () => {
          inFlight += 1;
          most = Math.max(most, inFlight);
          await new Promise((resolve) => setTimeout(resolve, 5));
          inFlight -= 1;
          return COUNTS;
        },
      });

      await service.findHealth({ projectIds });

      expect(labelAsks).toHaveLength(10);
      expect(most).toBe(4);
    });
  });
});
