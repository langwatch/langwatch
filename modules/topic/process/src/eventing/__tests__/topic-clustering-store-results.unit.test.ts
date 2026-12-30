/**
 * Regression: storeResults silently dropped assignments when ES was unconfigured.
 * Deleted ES dual-write; AssignTopic queue is now the only path.
 */
import { describe, expect, it } from "vitest";

import { storeResults } from "../topic-clustering-runner.intent.ts";
import { fakeRunnerDeps } from "./topic-clustering-runner.fixture.ts";

const sampleClusteringResult = {
  topics: [
    {
      id: "topic_a",
      name: "Greetings",
      centroid: [0.1, 0.2],
      p95_distance: 0.5,
    },
  ],
  subtopics: [],
  traces: [
    { trace_id: "trace_1", topic_id: "topic_a", subtopic_id: null },
    { trace_id: "trace_2", topic_id: "topic_a", subtopic_id: null },
  ],
  cost: { amount: 0, currency: "USD" as const },
};

describe("storeResults", () => {
  describe("when called with a clustering result", () => {
    /** @scenario "Trace assignments flow through the AssignTopic command queue" */
    it("emits AssignTopic commands for every assigned trace and does not touch Elasticsearch", async () => {
      // No ES code path exists on the runner's boundaries at all. If
      // storeResults accidentally re-grew one, it could only come through a
      // new dependency — the absence is the assertion.
      const deps = fakeRunnerDeps();
      await storeResults({
        deps,
        projectId: "project_regression",
        clusteringResult: sampleClusteringResult,
        isIncremental: false,
      });

      expect(deps.traces.assignTopic).toHaveBeenCalledTimes(2);
      expect(deps.traces.assignTopic).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: "project_regression",
          traceId: "trace_1",
          topicId: "topic_a",
          topicName: "Greetings",
        }),
      );
      expect(deps.traces.assignTopic).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: "project_regression",
          traceId: "trace_2",
          topicId: "topic_a",
          topicName: "Greetings",
        }),
      );
    });
  });

  describe("when an incremental run repairs labels that name missing topics", () => {
    const noAssignment = { ...sampleClusteringResult, topics: [], traces: [] };

    /** @scenario "A repaired conversation the service leaves unassigned is marked, so later runs skip it" */
    it("marks a conversation the service left unassigned with an empty label on each missing side", async () => {
      const deps = fakeRunnerDeps();

      await storeResults({
        deps,
        projectId: "project_regression",
        clusteringResult: noAssignment,
        isIncremental: true,
        danglingByTraceId: { trace_9: { topic: true, subtopic: false } },
      });

      expect(deps.traces.assignTopic).toHaveBeenCalledTimes(1);
      expect(deps.traces.assignTopic).toHaveBeenCalledWith(
        expect.objectContaining({ traceId: "trace_9", topicId: "", subtopicId: null }),
      );
    });

    /** @scenario "A repaired conversation the service leaves unassigned is marked, so later runs skip it" */
    it("assigns a repaired conversation the service did place, with no mark on that side", async () => {
      const deps = fakeRunnerDeps();

      await storeResults({
        deps,
        projectId: "project_regression",
        clusteringResult: sampleClusteringResult,
        isIncremental: true,
        danglingByTraceId: { trace_1: { topic: true, subtopic: false } },
      });

      expect(deps.traces.assignTopic).toHaveBeenCalledWith(
        expect.objectContaining({ traceId: "trace_1", topicId: "topic_a" }),
      );
    });
  });
});
