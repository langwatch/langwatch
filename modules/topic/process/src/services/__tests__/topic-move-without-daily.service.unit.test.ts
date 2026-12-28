/**
 * The move of an installation that jumps over the releases that still ran the daily clustering.
 * Spec: modules/topic/specs/daily-clustering-retired.feature
 */
import { TOPIC_CLUSTERING_EVALUATOR_TYPE } from "@langwatch/evaluator-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { AssignEvaluationTopicInput, TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { topicPipelineOverMemory } from "../../eventing/__tests__/topic-model-memory.fixture.ts";
import { MemoryTopicDefaultEvaluationRepository } from "../../repositories/memory/memory.topic-default-evaluation.repository.ts";
import { TopicDefaultAdoptionService } from "../topic-default-adoption.service.ts";
import { TopicEvaluationAssignmentService } from "../topic-evaluation-assignment.service.ts";
import { assigned, DAY, harness, MOVE_MONITOR, NOW, PROJECT } from "./topic-move.fixture.ts";

/**
 * A project as such a release left it: topic rows, their labelled traces and clustering costs,
 * with no evaluation, no move row and nothing on the topic stream.
 */
function leftByAnOldRelease() {
  const h = harness({
    traces: [assigned("trace_a", "topic_billing", 2), assigned("trace_b", "sub_tracking", 3)],
    costs: [{ amount: 0.6, atMs: NOW - 3 * DAY }],
  });
  const pipeline = topicPipelineOverMemory({ memory: h.store });
  const defaults = MemoryTopicDefaultEvaluationRepository.create(h.store);
  const labelled: AssignEvaluationTopicInput[] = [];
  const assignment = TopicEvaluationAssignmentService.create({
    defaults,
    adoption: TopicDefaultAdoptionService.create({
      defaults,
      monitors: h.monitorsApi,
      provisioning: {
        isActive: async ({ projectId }) =>
          (await h.service.findActiveDefaultEvaluations({ projectId })).length > 0,
      },
      now: () => NOW,
    }),
    topics: {
      findAll: async ({ projectId }) =>
        (await pipeline.repository.findSeedTopicRows(projectId)).map((row) => ({
          id: row.id,
          name: row.name,
          parentId: row.parentId,
          automaticallyGenerated: row.automaticallyGenerated,
        })),
    },
    evaluationTopics: h.evaluationTopics,
    seed: pipeline.migration,
    commands: pipeline.commands,
    traces: createApiFixture<TraceApi>({
      assignEvaluationTopic: async (input) => {
        labelled.push(input);
      },
    }),
    now: () => NOW,
  });
  const report = (label: string) =>
    assignment.assign({
      projectId: PROJECT,
      eventId: `event_${label}`,
      occurredAt: NOW,
      result: {
        evaluatorId: MOVE_MONITOR,
        evaluatorType: TOPIC_CLUSTERING_EVALUATOR_TYPE,
        traceId: `trace_of_${label}`,
        status: "processed",
        label,
        origin: null,
      },
    });
  return { h, defaults, labelled, report };
}

describe("given an installation that never ran a release with both ways to cluster", () => {
  describe("when its first upgrade already has no daily clustering", () => {
    /** @scenario "An installation that skips every release with the daily clustering still moves" */
    it("moves its topics, history and cap, and keeps the topic ids", async () => {
      const { h, defaults, labelled, report } = leftByAnOldRelease();
      await expect(defaults.find({ projectId: PROJECT })).resolves.toBeNull();

      // The evaluation module of this harness answers only `reportEvaluation`.
      const outcome = await h.move();

      expect(outcome.status).toBe("finalized");
      expect(h.monitors).toHaveLength(1);
      expect(h.monitors[0]).toMatchObject({ enabled: true, level: "batch", dailyCapUsd: 1.2 });
      const kept = await h.evaluationTopics.findForEvaluation({
        projectId: PROJECT,
        monitorId: MOVE_MONITOR,
      });
      expect(kept.map((each) => each.name).toSorted()).toEqual(["Billing", "Shipping"]);
      expect(h.reported.map((each) => [each.traceId, each.label])).toEqual([
        ["trace_a", "Billing"],
        ["trace_b", "Shipping"],
      ]);

      await report("Billing");
      expect(labelled).toMatchObject([
        { traceId: "trace_of_Billing", topicId: "topic_billing", topicName: "Billing" },
      ]);
    });

    /** @scenario "An installation that skips every release with the daily clustering still moves" */
    it("moves once when the step runs again", async () => {
      const { h } = leftByAnOldRelease();

      await h.move();
      const outcome = await h.move();

      expect(outcome.status).toBe("finalized");
      expect(h.monitors).toHaveLength(1);
      expect(h.reported).toHaveLength(2);
    });
  });
});
