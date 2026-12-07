/** @see modules/topic/specs/topic-health.feature */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Topic, TopicClusteringStatus } from "@langwatch/topic-contract";
import type {
  TraceApi,
  TraceTopicLabelCounts,
  TraceTopicLabelCountsInput,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { TopicHealthService } from "../topic-health.service.ts";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const WINDOW_START = Date.parse("2026-10-19T10:00:00Z");
const WINDOW_END = WINDOW_START + 7 * WEEK_MS;

const status = (over: Partial<TopicClusteringStatus> = {}): TopicClusteringStatus => ({
  lastRequestedAt: null,
  lastRequestTrigger: null,
  lastRunAt: null,
  lastRunOutcome: null,
  lastRunMode: null,
  lastRunSkippedReason: null,
  lastRunErrorCode: null,
  isLastRunErrorUserActionable: false,
  lastRunTracesProcessed: 0,
  lastRunTopicsCount: 0,
  lastRunSubtopicsCount: 0,
  isInProgress: false,
  isRunInFlight: false,
  nextRunAt: null,
  ...over,
});

const topic = (id: string, parentId: string | null = null): Topic => ({
  id,
  name: `secret name of ${id}`,
  parentId,
  automaticallyGenerated: true,
});

function serviceWith({
  topics,
  clustering = status(),
}: {
  topics: Topic[];
  clustering?: TopicClusteringStatus;
}) {
  const labelAsks: TraceTopicLabelCountsInput[] = [];
  const counts: TraceTopicLabelCounts = {
    windowStartMs: WINDOW_START,
    windowEndMs: WINDOW_END,
    weeks: [
      { weekStartMs: WINDOW_START, resolved: 3, dangling: 2, empty: 1, unlabelled: 4 },
      { weekStartMs: WINDOW_START + WEEK_MS, resolved: 5, dangling: 0, empty: 2, unlabelled: 1 },
    ],
  };
  const service = TopicHealthService.create({
    topics: {
      getAll: async () => topics,
      getClusteringStatus: async () => clustering,
    },
    traces: createApiFixture<TraceApi>({
      readTopicLabelCounts: async (input) => {
        labelAsks.push(input);
        return counts;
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
        topics: [topic("topic-a"), topic("topic-b"), topic("sub-a", "topic-a")],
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
        windowEndMs: WINDOW_END,
        labels: { resolved: 8, dangling: 2, empty: 3, unlabelled: 5 },
        weeks: [
          { weekStartMs: WINDOW_START, resolved: 3, dangling: 2, empty: 1, unlabelled: 4 },
          {
            weekStartMs: WINDOW_START + WEEK_MS,
            resolved: 5,
            dangling: 0,
            empty: 2,
            unlabelled: 1,
          },
        ],
        lastRunAt: null,
        lastRunOutcome: null,
        lastRunMode: null,
        lastRunErrorCode: null,
        isRunInProgress: false,
      });
      expect(JSON.stringify(health)).not.toContain("secret name");
    });

    it("answers every asked project in the order asked", async () => {
      const { service } = serviceWith({ topics: [topic("topic-a")] });

      const answered = await service.findHealth({ projectIds: ["project-2", "project-1"] });

      expect(answered.map((row) => row.projectId)).toEqual(["project-2", "project-1"]);
    });
  });

  describe("given a project whose last run failed", () => {
    /** @scenario "Topic health carries the last clustering run's state" */
    it("answers the run's time, outcome, mode, error code and whether one is running", async () => {
      const { service } = serviceWith({
        topics: [],
        clustering: status({
          lastRunAt: WINDOW_END - 1_000,
          lastRunOutcome: "failed",
          lastRunMode: "incremental",
          lastRunErrorCode: "clustering_service_unavailable",
          isInProgress: true,
        }),
      });

      const [health] = await service.findHealth({ projectIds: ["project-1"] });

      expect(health).toMatchObject({
        topics: 0,
        subtopics: 0,
        lastRunAt: WINDOW_END - 1_000,
        lastRunOutcome: "failed",
        lastRunMode: "incremental",
        lastRunErrorCode: "clustering_service_unavailable",
        isRunInProgress: true,
      });
    });
  });
});
