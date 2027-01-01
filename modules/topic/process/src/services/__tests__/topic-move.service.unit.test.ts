/**
 * The move to a topic clustering online evaluation: what it creates, its cap, its seeded topics.
 * Spec: modules/topic/specs/topic-move-to-evaluation.feature,
 * modules/topic/specs/topic-readers-switch.feature.
 */
import { reportEvaluationCommandDataSchema } from "@langwatch/evaluation-contract";
import {
  deriveEvaluatorEngine,
  parseStoredEvaluatorEngine,
  TOPIC_CLUSTERING_EVALUATOR_TYPE,
} from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import { dailySlotCron } from "../../rules/topic-clustering-process.rules.ts";
import {
  assigned,
  BEFORE,
  DAY,
  harness,
  MODEL,
  MOVE_MONITOR,
  NOW,
  PROJECT,
} from "./topic-move.fixture.ts";

describe("TopicMoveService", () => {
  describe("when the step moves a project", () => {
    /** @scenario "A project with topics gets an enabled batch-level topic clustering evaluation" */
    it("creates an enabled batch-level topic clustering evaluation at the project's daily slot", async () => {
      const h = harness();
      const before = [...h.store.clusteringProject(PROJECT).seedTopics];

      const outcome = await h.move();

      expect(outcome.status).toBe("finalized");
      expect(h.evaluators).toHaveLength(1);
      expect(h.evaluators[0]?.config).toEqual({
        evaluatorType: TOPIC_CLUSTERING_EVALUATOR_TYPE,
        settings: {},
      });
      expect(h.monitors).toHaveLength(1);
      expect(h.monitors[0]).toMatchObject({
        enabled: true,
        level: "batch",
        checkType: TOPIC_CLUSTERING_EVALUATOR_TYPE,
        evaluatorId: h.evaluators[0]?.id,
        schedule: { cron: dailySlotCron(PROJECT), timezone: "UTC" },
        systemCreated: true,
        batchStartsAt: new Date(BEFORE),
      });
      expect(h.store.clusteringProject(PROJECT).seedTopics).toEqual(before);
    });

    /** @scenario "A project whose traces carry conversation ids is grouped per conversation" */
    it("reads one item per conversation when traces carry conversation ids", async () => {
      const h = harness({ hasConversations: true });

      await h.move();

      expect(h.monitors[0]?.query).toContain("FROM conversations");
      expect(h.monitors[0]?.query).toContain("conversation(ConversationId)");
    });

    /** @scenario "A project with no conversation ids is grouped per trace" */
    it("reads one item per trace with its input when no trace carries a conversation id", async () => {
      const h = harness({ hasConversations: false });

      await h.move();

      expect(h.monitors[0]?.query).toContain("FROM traces");
      expect(h.monitors[0]?.query).toContain("CapturedInput AS input");
    });

    /** @scenario "The evaluation becomes the project's default topic evaluation" */
    it("answers the evaluation as the project's default topic evaluation", async () => {
      const h = harness();

      await h.move();

      await expect(h.service.findDefaultEvaluations({ projectId: PROJECT })).resolves.toEqual([
        { projectId: PROJECT, monitorId: MOVE_MONITOR, evaluatorId: h.evaluators[0]?.id },
      ]);
    });

    /** @scenario "The daily clustering resumes when a member deletes or pauses the project's topic evaluation" */
    it("answers no active topic evaluation once a member deleted or disabled it", async () => {
      const deleted = harness();
      const paused = harness();
      for (const h of [deleted, paused]) {
        await h.move();
        await expect(
          h.service.findActiveDefaultEvaluations({ projectId: PROJECT }),
        ).resolves.toHaveLength(1);
      }

      deleted.deleteMonitor(MOVE_MONITOR);
      paused.updateMonitor(MOVE_MONITOR, { enabled: false });

      for (const h of [deleted, paused]) {
        await expect(
          h.service.findActiveDefaultEvaluations({ projectId: PROJECT }),
        ).resolves.toEqual([]);
      }
    });

    /** @scenario "The daily clustering resumes for a moved project whose organization turns the editor flag off" */
    it("answers no active topic evaluation while the editor flag is off", async () => {
      const h = harness();
      await h.move();
      const active = () => h.service.findActiveDefaultEvaluations({ projectId: PROJECT });

      h.state.flag = "off";
      await expect(active()).resolves.toEqual([]);

      h.state.flag = "on";
      await expect(active()).resolves.toHaveLength(1);
    });

    /** @scenario "An unreadable editor flag leaves a moved project on its topic evaluation" */
    it("still answers the active topic evaluation while the editor flag cannot be read", async () => {
      const h = harness();
      await h.move();

      h.state.flag = "unreadable";

      await expect(
        h.service.findActiveDefaultEvaluations({ projectId: PROJECT }),
      ).resolves.toHaveLength(1);
    });

    /** @scenario "A project the step has not moved has no default topic evaluation" */
    it("answers no default topic evaluation before the step ran", async () => {
      const h = harness();

      await expect(h.service.findDefaultEvaluations({ projectId: PROJECT })).resolves.toEqual([]);
    });
  });

  describe("given the daily clustering's spend", () => {
    /** @scenario "The daily cap is twice the most the daily clustering spent in a day" */
    it("sets twice the most spent in one day over the last 90 days", async () => {
      const h = harness({
        costs: [
          { amount: 0.25, atMs: NOW - 3 * DAY },
          { amount: 0.35, atMs: NOW - 3 * DAY + 1000 },
          { amount: 0.5, atMs: NOW - 10 * DAY },
          { amount: 5, atMs: NOW - 120 * DAY },
        ],
      });

      await h.move();

      expect(h.monitors[0]?.dailyCapUsd).toBe(1.2);
    });

    /** @scenario "A project with little or no clustering spend gets the floor of 1 USD" */
    it("sets the 1 USD floor when nothing was spent", async () => {
      const h = harness();

      await h.move();

      expect(h.monitors[0]?.dailyCapUsd).toBe(1);
    });
  });

  describe("given the project's old topics", () => {
    /** @scenario "Top-level topics seed the evaluation's topics with their names, centroids and models" */
    it("seeds the top-level topics and leaves the subtopics out", async () => {
      const h = harness();

      await h.move();

      const kept = await h.evaluationTopics.findForEvaluation({
        projectId: PROJECT,
        monitorId: MOVE_MONITOR,
      });
      expect(kept.map(({ id: _id, ...rest }) => rest)).toEqual([
        { name: "Billing", centroid: [13, 1, 0], p95Distance: 0.3, embeddingsModel: MODEL },
        { name: "Shipping", centroid: [14, 1, 0], p95Distance: 0.3, embeddingsModel: MODEL },
      ]);
    });

    /** @scenario "Seeding never replaces topics the evaluation already found" */
    it("keeps the topics the evaluation already found when the step runs again", async () => {
      const h = harness();
      await h.evaluationTopics.replaceForEvaluation({
        projectId: PROJECT,
        monitorId: MOVE_MONITOR,
        topics: [{ name: "Found", centroid: [1], p95Distance: 0.2, embeddingsModel: MODEL }],
      });

      await h.move();

      const kept = await h.evaluationTopics.findForEvaluation({
        projectId: PROJECT,
        monitorId: MOVE_MONITOR,
      });
      expect(kept.map((row) => row.name)).toEqual(["Found"]);
    });
  });

  describe("given the previous release reads what the move wrote", () => {
    /** @scenario "The previous release reads what the move wrote" */
    it("writes an engine and results the previous release parses", async () => {
      const h = harness({ traces: [assigned("trace_a", "topic_billing", 1, "conv_1")] });

      await h.move();

      const evaluator = h.evaluators[0]!;
      const derived = deriveEvaluatorEngine({
        type: evaluator.type,
        config: evaluator.config,
        isDecisionModel: () => false,
      });
      expect(derived).toEqual({
        kind: "derived",
        engine: { kind: "specialised", evaluatorType: TOPIC_CLUSTERING_EVALUATOR_TYPE },
      });
      expect(
        parseStoredEvaluatorEngine(derived.kind === "derived" ? derived.engine : null),
      ).not.toBeNull();
      const previous = reportEvaluationCommandDataSchema.omit({ conversationId: true });
      const parsed = previous.safeParse(h.reported[0]);
      expect(parsed.success).toBe(true);
      expect(parsed.data).not.toHaveProperty("conversationId");
      expect(parsed.data).toMatchObject({ origin: "backfill", label: "Billing" });
    });
  });

  describe("when the step lists its projects", () => {
    it("walks only projects with topics", async () => {
      const h = harness();
      h.store.clusteringProject("project_empty");

      await expect(
        h.service.candidateTenants.findTenantIdsAfter({ cursor: null, limit: 10 }),
      ).resolves.toEqual([PROJECT]);
    });
  });
});
